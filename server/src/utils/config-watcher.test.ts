import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import { type Config, readConfigText } from "#utils/config.js";
import { updateDevices, watchConfig, type WatchOptions } from "#utils/config-watcher.js";

const dir = mkdtempSync(join(tmpdir(), "gitaway-watcher-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const device = (name: string, letter: string, write?: Device["write"]): Device => ({
  name,
  keyHash: letter.repeat(64),
  ...(write !== undefined && { write }),
});
const configText = (...devices: Device[]) => JSON.stringify({ roots: [dir], devices });

// The timers of the watcher don't keep the process alive
async function wait(ms = 60): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function watch(path: string, options: WatchOptions = {}) {
  const changes: Config[] = [];
  const messages: string[] = [];
  const { stop, check } = watchConfig(path, (config) => changes.push(config), {
    intervalMs: 10,
    log: (message) => messages.push(message),
    ...options,
  });
  return { changes, messages, stop, check };
}

test("devices are added and removed in the same array", () => {
  const first = device("3ds", "a");
  const devices = [first, device("phone", "b")];
  const same = devices;

  updateDevices(devices, [device("3ds", "a"), device("tablet", "c")]);

  assert.equal(devices, same);
  assert.equal(devices[0], first);
  assert.deepEqual(devices, [device("3ds", "a"), device("tablet", "c")]);
});

test("a device that stays keeps its object, with the new name and write", () => {
  const kept = device("3ds", "a");
  const devices = [kept];

  updateDevices(devices, [device("old 3ds", "a", true)]);
  assert.equal(devices[0], kept);
  assert.deepEqual(kept, device("old 3ds", "a", true));

  updateDevices(devices, [device("old 3ds", "a", false)]);
  assert.equal(kept.write, false);

  updateDevices(devices, [device("old 3ds", "a", ["/srv/app"])]);
  assert.deepEqual(kept.write, ["/srv/app"]);

  updateDevices(devices, [device("old 3ds", "a")]);
  assert.equal(devices[0], kept);
  assert.ok(!("write" in kept));
});

test("a repeated keyHash does not give the first one the permission of the second", () => {
  const devices = [device("3ds", "a")];

  updateDevices(devices, [device("3ds", "a"), device("copy", "a", true)]);

  assert.deepEqual(devices, [device("3ds", "a"), device("copy", "a", true)]);
});

test("a removed device loses the permission of the object that others hold", () => {
  const kept = device("3ds", "a", true);
  const removed = device("phone", "b", ["/srv/app"]);
  // With the same keyHash, only one object stays
  const repeated = device("copy", "a", true);
  const devices = [repeated, kept, removed];

  updateDevices(devices, [device("3ds", "a", ["/srv/web"])]);

  assert.equal(devices.length, 1);
  const [stays] = devices;
  assert.deepEqual(stays?.write, ["/srv/web"]);
  for (const other of [kept, repeated, removed].filter((other) => other !== stays)) {
    assert.ok(!("write" in other), other.name);
  }
});

test("each change is given once, also when the file is replaced with a rename", async (t) => {
  const path = join(dir, "renamed.json");
  writeFileSync(path, configText());
  const { changes, messages, stop } = watch(path);
  t.after(stop);

  await wait();
  assert.equal(changes.length, 0);

  for (const name of ["first", "second"]) {
    writeFileSync(`${path}.new`, configText(device(name, "a")));
    renameSync(`${path}.new`, path);
    await wait();
  }

  assert.deepEqual(changes.map((config) => config.devices[0]?.name), ["first", "second"]);
  assert.deepEqual(messages, []);
});

test("a change made after the server read the file is not missed", async (t) => {
  const path = join(dir, "early.json");
  writeFileSync(path, configText());
  const text = readConfigText(path);
  writeFileSync(path, configText(device("3ds", "a")));

  const { changes, stop } = watch(path, { text });
  t.after(stop);
  await wait();

  assert.equal(changes.length, 1);
});

test("an invalid or missing file keeps the previous config, and is said once", async (t) => {
  const path = join(dir, "broken.json");
  writeFileSync(path, configText());
  const { changes, messages, stop } = watch(path);
  t.after(stop);

  writeFileSync(path, "{");
  await wait();
  rmSync(path);
  await wait();
  // It can't be read as a file
  mkdirSync(path);
  await wait();

  assert.equal(changes.length, 0);
  assert.equal(messages.length, 3);
  assert.equal(messages[0], "The config file is not valid JSON. Keeping the previous config");
  assert.equal(messages[1], "The config file is gone. Keeping the previous config");
  assert.match(messages[2]!, /^The config file can't be read: .*EISDIR.*Keeping the previous config$/);

  rmSync(path, { recursive: true });
  writeFileSync(path, configText(device("3ds", "a")));
  await wait();
  assert.equal(changes.length, 1);
});

test("a file that did not exist when the server started is read when it appears", async (t) => {
  const path = join(dir, "later.json");
  const { changes, messages, stop } = watch(path, { text: null });
  t.after(stop);

  await wait();
  writeFileSync(path, configText(device("3ds", "a")));
  await wait();

  assert.equal(changes.length, 1);
  assert.deepEqual(messages, []);
});

test("a change can be applied at once, and is given once", async (t) => {
  const path = join(dir, "checked.json");
  writeFileSync(path, configText());
  const { changes, stop, check } = watch(path, { intervalMs: 60_000 });
  t.after(stop);

  writeFileSync(path, configText(device("3ds", "a")));
  check();
  check();

  assert.equal(changes.length, 1);
});

test("nothing is given after stopping", async () => {
  const path = join(dir, "stopped.json");
  writeFileSync(path, configText());
  const { changes, stop } = watch(path);

  stop();
  writeFileSync(path, configText(device("3ds", "a")));
  await wait();

  assert.equal(changes.length, 0);
});
