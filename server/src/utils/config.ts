import { chmodSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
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
    throw new Error('devices must be a list of { name, keyHash } objects, with an optional "write" that is true or false');
  }

  if (lan !== undefined && !isLanConfig(lan)) {
    throw new Error('lan must be an { interface } object, with an optional "port" from 1 to 65535');
  }

  // With the fields that are not known, so that writing the file keeps them
  return { ...data, roots, devices };
}

// Returns null if the file doesn't exist
export function readConfig(path: string): Config | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return parseConfig(text);
}

// What the server needs to start: at least one root, and all of them real folders
export function loadServerConfig(path: string): Config {
  const config = readConfig(path);
  if (!config) {
    throw new Error(`Config file not found: ${path}`);
  }
  if (config.roots.length === 0) {
    throw new Error(`Add at least one folder to roots in ${path}`);
  }

  const roots = config.roots.map((root) => {
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`This root is not a folder: ${root}`);
    }
    return realpathSync(root);
  });

  return { ...config, roots };
}

export function writeConfig(path: string, config: Config): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // The mode above only applies to new files
  chmodSync(path, 0o600);
}

function isLanConfig(value: unknown): value is LanConfig {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { interface: name, port = 1 } = value as Record<string, unknown>;

  return typeof name === "string" && name !== "" && typeof port === "number" && Number.isInteger(port)
    && port >= 1 && port <= 65535;
}

function isDevice(value: unknown): value is Device {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { name, keyHash, write } = value as Record<string, unknown>;

  return typeof name === "string" && name !== "" && typeof keyHash === "string" && KEY_HASH_REGEX.test(keyHash)
    && (write === undefined || typeof write === "boolean");
}
