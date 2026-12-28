import { createHmac, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir, type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { canWriteSomewhere, type Device } from "#contexts/devices/domain/device.entity.js";
import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";
import type { DeviceCommitRepository } from "#contexts/repos/infrastructure/device-commit.repository.contract.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";
import { type Config, parseConfig, readConfigText, writeConfig } from "#utils/config.js";
import { createFolderDialog, type FolderDialog } from "#utils/folder-dialog.js";
import { HttpError } from "#utils/http-error.js";
import { LAN_PORT } from "#utils/lan-server.js";
import { findLanInterfaces, getNetworkCidr, getPrivateNetworks } from "#utils/network.js";
import { expandHome, findFirewall, type Firewall, getFirewallHint } from "#utils/pair-setup.js";

const COMMITS_SHOWN = 50;

export type SetupOptions = {
  configPath: string;
  pcName: string;
  // What the server is using now, with the text of the file that it took it from
  getApplied: () => { config: Config; text: string | null };
  // Applies what was just written to the config file
  checkConfig: () => void;
  getLanProblems: () => string[];
  locationRepository: RepoLocationRepository;
  commitRepository: DeviceCommitRepository;
  getInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  isPhysical?: (name: string) => boolean;
  findFirewall?: () => Firewall | undefined;
  folderDialog?: FolderDialog;
};

export type SetupState = {
  // Changes with the config file
  revision: string;
  pcName: string;
  // Why the file is not being used
  configProblem: string | null;
  devices: { id: string; name: string; write: boolean | string[] }[];
  folders: { path: string; problem: string | null }[];
  lan: { interface: string; port: number; address: string | null; problems: string[] } | null;
  interfaces: { name: string; address: string }[];
  // The commands that open the ports, if the local network is on
  firewall: string | null;
  // Whether there is a program that shows the folders of this PC
  canChooseFolder: boolean;
};

export type SetupRepos = {
  repos: { path: string; name: string; folder: string }[];
};

// What the local page reads and changes. Every field that goes out is copied by name, so that nothing
// else of the config, such as the hashes of the keys, can leave the server.
export class SetupService {
  // New in each run, so that ids and revisions say nothing about what they come from
  private secret = randomBytes(32);
  // Looked for once, as it runs commands
  private firewall: { name: Firewall | undefined } | undefined;
  // Shared by the requests that arrive while it goes on
  private search: Promise<SetupRepos> | undefined;
  // One of each at a time, as they can take long
  private isChecking = false;
  private isChoosing = false;
  private folderDialog: FolderDialog;

  constructor(private options: SetupOptions) {
    this.folderDialog = options.folderDialog ?? createFolderDialog();
  }

  getState(): SetupState {
    const { pcName, getApplied } = this.options;
    const { config, text } = getApplied();
    const interfaces = this.getInterfaces();

    return {
      revision: this.getRevision(text),
      pcName,
      configProblem: this.getConfigProblem(text),
      devices: config.devices.map((device, i) => ({
        id: this.getDeviceId(device, i),
        name: device.name,
        write: getWrite(device),
      })),
      folders: config.roots.map((path) => ({ path, problem: getFolderProblem(path) })),
      ...this.getLan(config, interfaces),
      interfaces: this.findCards(interfaces).map(({ name, network }) => ({ name, address: network.address })),
      canChooseFolder: this.folderDialog.isAvailable(),
    };
  }

  // The permission of a device: false, true or the paths of some repos
  async setWrite(revision: unknown, id: unknown, write: unknown): Promise<void> {
    const wanted = parseWrite(write);
    // Looked for before reading the file, as nothing slow can go between that and writing it
    const found = await this.findRepoPaths(wanted);

    this.edit(revision, (config) => {
      const at = this.findDevice(config, id);
      const { write: old, ...device } = config.devices[at]!;
      checkRepoList(wanted, found, old);
      // Without the field, rather than with false or an empty list
      const next = canWriteSomewhere({ ...device, write: wanted }) ? { ...device, write: wanted } : device;
      return { ...config, devices: config.devices.map((other, i) => (i === at ? next : other)) };
    });
  }

  // The repos that a list of permission can have. Only a list needs the search.
  async findRepoPaths(write: boolean | string[]): Promise<string[]> {
    return Array.isArray(write) && write.length > 0 ? (await this.getRepos()).repos.map(({ path }) => path) : [];
  }

  removeDevice(revision: unknown, id: unknown): void {
    this.edit(revision, (config) => {
      const at = this.findDevice(config, id);
      return { ...config, devices: config.devices.filter((_, i) => i !== at) };
    });
  }

  // What a folder has, before adding it
  async checkFolder(path: unknown): Promise<{ path: string; repos: number }> {
    const folder = getFolder(path);
    if (this.isChecking) {
      throw new HttpError(409, "Another folder is being checked. Try again in a moment", "busy");
    }
    this.isChecking = true;
    try {
      const repos = await new RepoLocationFilesystemRepository([folder]).findAll();
      return { path: folder, repos: repos.length };
    } finally {
      this.isChecking = false;
    }
  }

  addFolder(revision: unknown, path: unknown): void {
    const folder = getFolder(path);
    this.edit(revision, (config) => {
      if (config.roots.some((root) => resolve(root) === folder)) {
        throw new HttpError(409, "That folder is already there", "folder-exists");
      }
      return { ...config, roots: [...config.roots, folder] };
    });
  }

  // As it is written in the file, so that one that is gone can be removed too
  removeFolder(revision: unknown, path: unknown): void {
    this.edit(revision, (config) => {
      if (typeof path !== "string" || !config.roots.includes(path)) {
        throw new HttpError(404, "That folder is not in the config", "unknown-folder");
      }
      return { ...config, roots: config.roots.filter((root) => root !== path) };
    });
  }

  // null if the user cancels
  async chooseFolder(signal: AbortSignal): Promise<{ path: string | null }> {
    if (this.isChoosing) {
      throw new HttpError(409, "A window to choose a folder is already open", "busy");
    }
    this.isChoosing = true;
    try {
      const result = await this.folderDialog.choose(signal);
      if (result.status === "unavailable") {
        throw new HttpError(409, "Can't open a window here. Type the path instead", "no-dialog");
      }
      if (result.status === "failed") {
        throw new HttpError(500, "The window to choose a folder failed. Type the path instead", "dialog-failed");
      }
      return { path: result.path };
    } finally {
      this.isChoosing = false;
    }
  }

  // null turns the local network off
  setLan(revision: unknown, card: unknown): void {
    if (card !== null && typeof card !== "string") {
      throw invalidRequest("interface must be the name of a network card, or null");
    }
    this.edit(revision, (config) => {
      const { lan, ...rest } = config;
      if (card === null) {
        return rest;
      }
      // Its port and anything else stay with the same card
      if (lan?.interface === card) {
        return config;
      }
      if (!this.findCards(this.getInterfaces()).some(({ name }) => name === card)) {
        throw new HttpError(400, "That network card has no private IPv4 address", "unknown-interface");
      }
      return { ...rest, lan: { interface: card } };
    });
  }

  // It walks the folders, so the page only asks for it now and then
  getRepos(): Promise<SetupRepos> {
    this.search ??= this.options.locationRepository.findAll()
      .then((locations) => ({ repos: locations.map(({ path, name, root }) => ({ path, name, folder: root })) }))
      .finally(() => (this.search = undefined));
    return this.search;
  }

  getCommits(): { commits: DeviceCommit[] } {
    const commits = this.options.commitRepository.findLast(COMMITS_SHOWN)
      .map(({ date, device, repo, branch, hash, title }) => ({ date, device, repo, branch, hash, title }));
    return { commits };
  }

  // The config file as it is now, for a change made over what has that revision
  readConfigAt(revision: unknown): Config {
    const { config, text } = this.readFile();
    // Of what is in the disk, which may not be applied yet
    if (revision !== this.getRevision(text)) {
      throw new HttpError(409, "The config changed. Check it and try again", "config-changed");
    }
    return config;
  }

  // A change over what the file has now, whatever it is. Nothing is awaited in it, so
  // that no other change can go between reading the file and writing it.
  update(change: (config: Config) => Config): void {
    const { config, text } = this.readFile();
    // Deleting it revokes nothing, so a new one would lose the devices and the folders
    if (text === null && this.options.getApplied().text !== null) {
      throw new HttpError(409, "The config file is gone. Put it back first", "config-gone");
    }
    this.writeFile(change(config));
  }

  // As update, but refused if the file is not the one that the page showed
  private edit(revision: unknown, change: (config: Config) => Config): void {
    this.writeFile(change(this.readConfigAt(revision)));
  }

  private readFile(): { config: Config; text: string | null } {
    let text: string | null;
    try {
      text = readConfigText(this.options.configPath);
    } catch {
      throw new HttpError(409, "The config file can't be read", "config-unreadable");
    }
    try {
      // Never over a file that is not valid, which would lose what it has
      return { config: text === null ? { roots: [], devices: [] } : parseConfig(text), text };
    } catch (error) {
      throw new HttpError(409, `${(error as Error).message}. Fix the config file first`, "config-invalid");
    }
  }

  private writeFile(config: Config): void {
    try {
      writeConfig(this.options.configPath, config);
    } catch (error) {
      console.error(`Can't save the config file: ${(error as Error).message}`);
      throw new HttpError(500, "Can't save the config file. The log of gitaway says why", "config-not-saved");
    }
    this.options.checkConfig();
  }

  private getRevision(text: string | null): string {
    return this.sign("revision", text === null ? "no file" : `file\0${text}`);
  }

  // With the position, so that two with the same key have their own
  private getDeviceId({ keyHash }: Device, at: number): string {
    return this.sign("device", `${at}\0${keyHash}`);
  }

  private findDevice({ devices }: Config, id: unknown): number {
    const at = devices.findIndex((device, i) => this.getDeviceId(device, i) === id);
    if (at < 0) {
      throw new HttpError(404, "That device is not in the config", "unknown-device");
    }
    return at;
  }

  private getInterfaces(): NodeJS.Dict<NetworkInterfaceInfo[]> {
    return (this.options.getInterfaces ?? networkInterfaces)();
  }

  private findCards(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>) {
    const isPhysical = this.options.isPhysical ?? ((name: string) => existsSync(`/sys/class/net/${name}/device`));
    return findLanInterfaces(interfaces, isPhysical);
  }

  private sign(kind: string, value: string): string {
    return createHmac("sha256", this.secret).update(`${kind}\0${value}`).digest("hex").slice(0, 32);
  }

  // The messages of parseConfig never have anything of the file
  private getConfigProblem(applied: string | null): string | null {
    const kept = "The server keeps the previous one";
    let text: string | null;
    try {
      text = readConfigText(this.options.configPath);
    } catch {
      return `The config file can't be read. ${kept}`;
    }
    if (text === null) {
      return applied === null ? null : `The config file is gone. ${kept}`;
    }
    try {
      parseConfig(text);
    } catch (error) {
      return `${(error as Error).message}. ${kept}`;
    }
    return null;
  }

  private getLan({ lan }: Config, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): Pick<SetupState, "lan" | "firewall"> {
    if (!lan) {
      return { lan: null, firewall: null };
    }
    const port = lan.port ?? LAN_PORT;
    const network = getPrivateNetworks(lan.interface, interfaces)[0];
    let firewall = null;
    if (network) {
      this.firewall ??= { name: (this.options.findFirewall ?? findFirewall)() };
      firewall = getFirewallHint(this.firewall.name, getNetworkCidr(network), port);
    }

    return {
      lan: {
        interface: lan.interface,
        port,
        address: network?.address ?? null,
        // Nothing is tried without an address, so an old problem says nothing
        problems: network ? this.options.getLanProblems() : [],
      },
      firewall,
    };
  }
}

export function invalidRequest(message: string): HttpError {
  return new HttpError(400, message, "invalid-request");
}

// The permission that the page asks for, without repeated repos
export function parseWrite(write: unknown): boolean | string[] {
  if (typeof write === "boolean") {
    return write;
  }
  if (!Array.isArray(write) || !write.every((path) => typeof path === "string")) {
    throw invalidRequest("write must be true, false or a list of paths");
  }
  return [...new Set<string>(write)];
}

// Each repo of a list is one of those found now, or was already in the one of the device
export function checkRepoList(write: boolean | string[], found: string[], old: Device["write"]): void {
  const known = new Set([...found, ...(Array.isArray(old) ? old : [])]);
  if (Array.isArray(write) && !write.every((path) => known.has(path))) {
    throw new HttpError(400, "Only repos of your folders can be in the list", "unknown-repo");
  }
}

// The absolute path of a folder that exists, from what the user wrote or chose. It is not
// resolved, as roots keeps what the user wrote.
function getFolder(path: unknown): string {
  if (typeof path !== "string" || path.includes("\0")) {
    throw invalidRequest("path must be a path");
  }
  const expanded = expandHome(path, homedir());
  if (!isAbsolute(expanded)) {
    throw new HttpError(400, "Write the whole path, from / or ~", "invalid-path");
  }
  const folder = resolve(expanded);
  if (getFolderProblem(folder) !== null) {
    throw new HttpError(400, "That is not a folder", "not-a-folder");
  }
  return folder;
}

// An empty list is the same as no permission
function getWrite({ write }: Device): boolean | string[] {
  if (Array.isArray(write)) {
    return write.length > 0 ? [...write] : false;
  }
  return write === true;
}

// Without looking inside, as it is asked for all the time
function getFolderProblem(path: string): string | null {
  try {
    return statSync(path).isDirectory() ? null : "Not a folder";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "Not found" : "Can't be read";
  }
}
