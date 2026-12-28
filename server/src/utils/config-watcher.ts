import type { Device } from "#contexts/devices/domain/device.entity.js";
import { type Config, parseConfig, readConfigText } from "#utils/config.js";

// Applies the changes to the config file while the server runs

const INTERVAL_MS = 500;

export type WatchOptions = {
  // What the file had when the server read it. Without it, it is read now.
  text?: string | null;
  intervalMs?: number;
  log?: (message: string) => void;
};

// Changes the same array, which everything that looks for a device holds. A device that stays
// keeps its object too, because an open connection is matched with it. One that is removed loses
// its write permission, as a commit that waits its turn still holds it.
export function updateDevices(current: Device[], next: Device[]): void {
  const previous = new Map(current.map((device) => [device.keyHash, device]));
  const devices = next.map((device) => {
    const kept = previous.get(device.keyHash);
    if (!kept) {
      return device;
    }
    // Only once, so that a repeated keyHash doesn't share the object
    previous.delete(device.keyHash);
    kept.name = device.name;
    if (device.write === undefined) {
      delete kept.write;
    } else {
      kept.write = device.write;
    }
    return kept;
  });
  // By object, as a repeated keyHash can have more than one
  const stays = new Set(devices);
  for (const device of current) {
    if (!stays.has(device)) {
      delete device.write;
    }
  }
  current.splice(0, current.length, ...devices);
}

export type ConfigWatcher = {
  stop: () => void;
  // Applies now a change that was just written, rather than in the next interval
  check: () => void;
};

// Calls onChange when the file has a new config, with its text. The text is compared
// in each interval, because fs.watch loses a file that is replaced with a rename.
export function watchConfig(
  path: string,
  onChange: (config: Config, text: string) => void,
  options: WatchOptions = {},
): ConfigWatcher {
  const { intervalMs = INTERVAL_MS, log = console.log } = options;
  // Null if there is no file, and an error message if it can't be read
  function read(): { text: string | null; problem?: string } {
    try {
      const text = readConfigText(path);
      return text === null ? { text, problem: "The config file is gone" } : { text };
    } catch (error) {
      const message = `The config file can't be read: ${(error as Error).message}`;
      return { text: message, problem: message };
    }
  }

  let last = options.text === undefined ? read().text : options.text;
  function check(): void {
    const { text, problem } = read();
    // So a problem is only said once
    if (text === last) {
      return;
    }
    last = text;

    let config: Config;
    try {
      if (problem !== undefined) {
        throw new Error(problem);
      }
      config = parseConfig(text!);
    } catch (error) {
      log(`${(error as Error).message}. Keeping the previous config`);
      return;
    }
    onChange(config, text!);
  }

  const timer = setInterval(check, intervalMs).unref();

  return { stop: () => clearInterval(timer), check };
}
