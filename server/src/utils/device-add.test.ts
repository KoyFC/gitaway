import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { readConfig } from "#utils/config.js";

const dir = mkdtempSync(join(tmpdir(), "gitaway-device-"));
const configPath = join(dir, "config.json");
const script = fileURLToPath(new URL("./device-add.ts", import.meta.url));
after(() => rmSync(dir, { recursive: true, force: true }));

function addDevice(...args: string[]) {
  return spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", script, ...args], {
    env: { ...process.env, GITAWAY_CONFIG: configPath },
    encoding: "utf8",
  });
}

test("device:add prints a working key and stores only its hash", () => {
  const { status, stdout } = addDevice("3ds");
  assert.equal(status, 0);

  const key = stdout.match(/shown again\): (\S+)/)?.[1] ?? "";
  assert.ok(key.length >= 43);
  assert.ok(!readFileSync(configPath, "utf8").includes(key));

  const devices = readConfig(configPath)?.devices ?? [];
  assert.equal(new DeviceAuthenticator(devices).authenticate(key).name, "3ds");
});

test("device:add rejects repeated and invalid names", () => {
  assert.equal(addDevice("3ds").status, 1);
  assert.equal(addDevice("two words").status, 1);
  assert.equal(addDevice().status, 1);
  assert.equal(readConfig(configPath)?.devices.length, 1);
});
