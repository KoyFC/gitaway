import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { getConfigPath, readConfig, writeConfig } from "#utils/config.js";
import { NAME_REGEX } from "#utils/device-name.js";

// Adds a device and prints its key. Run it with: npm run device:add -- <name>

try {
  const name = process.argv[2] ?? "";
  if (!NAME_REGEX.test(name)) {
    throw new Error("Usage: npm run device:add -- <name> (letters, digits, - and _, up to 32)");
  }

  const path = getConfigPath();
  const config = readConfig(path) ?? { roots: [], devices: [] };
  if (config.devices.some((device) => device.name === name)) {
    throw new Error(`There is already a device called ${name}. Remove it from ${path} to replace its key`);
  }

  const key = generateDeviceKey();
  config.devices.push({ name, keyHash: hashDeviceKey(key) });
  writeConfig(path, config);

  console.log(`Device ${name} added to ${path}`);
  console.log(`Key (it won't be shown again): ${key}`);
  console.log('It can only read. To let it commit, add "write": true to it in that file');
  if (config.roots.length === 0) {
    console.log("Now add the folders with your repos to roots in that file");
  }
  console.log("A running server applies it on its own, but a change to roots needs a restart");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
