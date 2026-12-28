import { createHmac, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";
import type { DeviceCommitRepository } from "#contexts/repos/infrastructure/device-commit.repository.contract.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";
import { type Config, parseConfig, readConfigText } from "#utils/config.js";
import { LAN_PORT } from "#utils/lan-server.js";
import { findLanInterfaces, getNetworkCidr, getPrivateNetworks } from "#utils/network.js";
import { findFirewall, type Firewall, getFirewallHint } from "#utils/pair-setup.js";

const COMMITS_SHOWN = 50;

export type SetupOptions = {
  configPath: string;
  pcName: string;
  // What the server is using now, with the text of the file that it took it from
  getApplied: () => { config: Config; text: string | null };
  getLanProblems: () => string[];
  locationRepository: RepoLocationRepository;
  commitRepository: DeviceCommitRepository;
  getInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  isPhysical?: (name: string) => boolean;
  findFirewall?: () => Firewall | undefined;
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
};

export type SetupRepos = {
  repos: { path: string; name: string; folder: string }[];
};

// What the local page reads. Every field that goes out is copied by name, so that nothing
// else of the config, such as the hashes of the keys, can leave the server.
export class SetupService {
  // New in each run, so that ids and revisions say nothing about what they come from
  private secret = randomBytes(32);
  // Looked for once, as it runs commands
  private firewall: { name: Firewall | undefined } | undefined;
  // Shared by the requests that arrive while it goes on
  private search: Promise<SetupRepos> | undefined;

  constructor(private options: SetupOptions) {}

  getState(): SetupState {
    const { pcName, getApplied } = this.options;
    const { config, text } = getApplied();
    const getInterfaces = this.options.getInterfaces ?? networkInterfaces;
    const isPhysical = this.options.isPhysical ?? ((name: string) => existsSync(`/sys/class/net/${name}/device`));
    const interfaces = getInterfaces();

    return {
      revision: this.sign("revision", text === null ? "no file" : `file\0${text}`),
      pcName,
      configProblem: this.getConfigProblem(text),
      devices: config.devices.map((device, i) => ({
        id: this.sign("device", `${i}\0${device.keyHash}`),
        name: device.name,
        write: getWrite(device),
      })),
      folders: config.roots.map((path) => ({ path, problem: getFolderProblem(path) })),
      ...this.getLan(config, interfaces),
      interfaces: findLanInterfaces(interfaces, isPhysical)
        .map(({ name, network }) => ({ name, address: network.address })),
    };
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
