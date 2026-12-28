import {
  chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { Device } from "#contexts/devices/domain/device.entity.js";

export type Config = {
  // Folders whose repos can be read through the API
  roots: string[];
  devices: Device[];
  // Without it, nothing is opened to the local network
  lan?: LanConfig;
}

export type LanConfig = {
  interface: string;
  port?: number;
}

const KEY_HASH_REGEX = /^[0-9a-f]{64}$/;

// It lives outside the repo so that nothing in it can be committed
export function getConfigPath(): string {
  return process.env.GITAWAY_CONFIG ?? join(homedir(), ".config", "gitaway", "config.json");
}

// The port of an environment variable, or the usual one without it
export function readPort(name: string, fallback: number): number {
  const port = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer from 1 to 65535`);
  }
  return port;
}

// Where the history of commits is kept. Beside a config of another place, so that trying
// it doesn't write in the real history.
export function getStatePath(): string {
  const { GITAWAY_STATE, GITAWAY_CONFIG, XDG_STATE_HOME } = process.env;
  if (GITAWAY_STATE) {
    return GITAWAY_STATE;
  }
  if (GITAWAY_CONFIG !== undefined) {
    return join(dirname(GITAWAY_CONFIG), "commits.jsonl");
  }
  return join(XDG_STATE_HOME || join(homedir(), ".local", "state"), "gitaway", "commits.jsonl");
}

export function parseConfig(text: string): Config {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The config file is not valid JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("The config file must contain a JSON object");
  }
  const { roots, devices, lan } = data as Record<string, unknown>;

  if (!Array.isArray(roots) || !roots.every((root) => typeof root === "string" && isAbsolute(root))) {
    throw new Error("roots must be a list of absolute paths");
  }
  if (!Array.isArray(devices) || !devices.every(isDevice)) {
    throw new Error('devices must be a list of { name, keyHash } objects, with an optional "write" that is true, false or a list of absolute paths of repos');
  }

  if (lan !== undefined && !isLanConfig(lan)) {
    throw new Error('lan must be an { interface } object, with an optional "port" from 1 to 65535');
  }

  // With the fields that are not known, so that writing the file keeps them
  return { ...data, roots, devices };
}

// Returns null if the file doesn't exist
export function readConfigText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

// Returns null if the file doesn't exist
export function readConfig(path: string): Config | null {
  const text = readConfigText(path);
  return text === null ? null : parseConfig(text);
}

// Without a file the server starts empty, and the watcher reads it when it appears. The roots are
// not resolved here, as a folder can appear or go away while the server runs.
export function loadServerConfig(path: string, text = readConfigText(path)): Config {
  return text === null ? { roots: [], devices: [] } : parseConfig(text);
}

export function writeConfig(path: string, config: Config): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Renaming over a link would replace it, so what it points to is written instead
  const target = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(path) : path;
  // Renamed at the end, so that a running server never reads half a file
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    // The mode above only applies to new files, and the umask can change it
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function isLanConfig(value: unknown): value is LanConfig {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { interface: name, port = 1 } = value as Record<string, unknown>;

  return typeof name === "string" && name !== "" && typeof port === "number" && Number.isInteger(port)
    && port >= 1 && port <= 65535;
}

function isPathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((path) => typeof path === "string" && isAbsolute(path));
}

function isDevice(value: unknown): value is Device {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { name, keyHash, write } = value as Record<string, unknown>;

  return typeof name === "string" && name !== "" && typeof keyHash === "string" && KEY_HASH_REGEX.test(keyHash)
    && (write === undefined || typeof write === "boolean" || isPathList(write));
}
