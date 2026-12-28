import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import type { DialogResult } from "#utils/folder-dialog.js";
import type { SetupOptions } from "#contexts/setup/application/setup.service.js";
import { startSetupPage } from "#utils/test-page.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
after(() => temp.remove());
const repos = join(temp.path, "repos");
const app1 = new TestRepo(join(repos, "app")).path;
const web = new TestRepo(join(repos, "web")).path;

const empty = join(temp.path, "empty");
mkdirSync(empty);

const KEY = generateDeviceKey();
const KEY_HASH = hashDeviceKey(KEY);
const OTHER_HASH = "cd".repeat(32);

// The window of the folders always chooses the repos
const start = (t: TestContext, config: object | null, options: Partial<SetupOptions> = {}) =>
  startSetupPage(t, temp.path, config, {
    folderDialog: { isAvailable: () => true, choose: async () => ({ status: "done", path: repos }) },
    ...options,
  });

const code = ({ status, body }: { status: number; body: any }) => [status, body.code];

test("the permission of a device is saved, keeping what is not known", async (t) => {
  const server = await start(t, {
    roots: [repos],
    devices: [{ name: "3ds", keyHash: KEY_HASH, note: "of-device", write: ["/gone/repo"] }],
    lan: { interface: "test0", port: 9000, extra: "of-lan" },
    other: "of-config",
  });
  const id = (await server.state()).devices[0].id;
  const set = (write: unknown) => server.change("devices/write", { id, write });

  // One that is not found now stays, as it was already there
  let answer = await set(["/gone/repo", app1, app1]);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual(answer.body.devices[0].write, ["/gone/repo", app1]);
  assert.deepEqual(server.file(), {
    roots: [repos],
    devices: [{ name: "3ds", keyHash: KEY_HASH, note: "of-device", write: ["/gone/repo", app1] }],
    lan: { interface: "test0", port: 9000, extra: "of-lan" },
    other: "of-config",
  });

  assert.equal((await set(true)).body.devices[0].write, true);
  for (const nothing of [false, []]) {
    await set(true);
    answer = await set(nothing);
    assert.equal(answer.body.devices[0].write, false);
    assert.ok(!("write" in server.file().devices[0]));
  }

  const before = readFileSync(server.configPath, "utf8");
  for (const write of [["/invented"], [repos], [`${app1}/`], ["app"], ["/gone/repo"]]) {
    assert.deepEqual(code(await set(write)), [400, "unknown-repo"], write[0]);
  }
  for (const write of ["true", 1, null, undefined, [1], {}]) {
    assert.deepEqual(code(await set(write)), [400, "invalid-request"], String(write));
  }
  assert.deepEqual(code(await server.change("devices/write", { id: "x", write: true })), [404, "unknown-device"]);
  assert.equal(readFileSync(server.configPath, "utf8"), before);
  assert.ok(!server.received().includes(KEY_HASH));
});

test("of two devices with the same name and key, only the chosen one changes", async (t) => {
  const twin = { name: "3ds", keyHash: OTHER_HASH };
  const server = await start(t, { roots: [], devices: [twin, twin] });
  const [, second] = (await server.state()).devices;

  await server.change("devices/write", { id: second.id, write: true });
  assert.deepEqual(server.file().devices, [twin, { ...twin, write: true }]);

  const [first] = (await server.state()).devices;
  await server.change("devices/remove", { id: first.id });
  assert.deepEqual(server.file().devices, [{ ...twin, write: true }]);
});

test("a change made by hand since the page read the file is not overwritten", async (t) => {
  const server = await start(t, { roots: [], devices: [{ name: "3ds", keyHash: KEY_HASH }] });
  const { revision, devices: [{ id }] } = await server.state();
  // Not applied yet, so the page still shows the old one
  const edited = JSON.stringify({ roots: [], devices: [{ name: "renamed", keyHash: KEY_HASH }] });
  writeFileSync(server.configPath, edited);
  assert.equal((await server.state()).revision, revision);

  for (const [path, body] of [
    ["devices/write", { id, write: true }], ["devices/remove", { id }], ["folders/add", { path: repos }],
    ["folders/remove", { path: repos }], ["lan", { interface: "test0" }],
  ] as const) {
    assert.deepEqual(code(await server.post(path, { revision, ...body })), [409, "config-changed"], path);
    assert.deepEqual(code(await server.post(path, body)), [409, "config-changed"], path);
  }
  assert.equal(readFileSync(server.configPath, "utf8"), edited);
});

test("a file that is not valid is never written", async (t) => {
  const server = await start(t, { roots: [], devices: [] });
  const { revision } = await server.state();

  for (const text of [`{"roots": ["secret-text"`, `{"roots": ["secret-text"], "devices": []}`]) {
    writeFileSync(server.configPath, text);
    for (const [path, body] of [["folders/add", { path: repos }], ["lan", { interface: null }]] as const) {
      assert.deepEqual(code(await server.post(path, { revision, ...body })), [409, "config-invalid"], path);
    }
    assert.equal(readFileSync(server.configPath, "utf8"), text);
  }
  rmSync(server.configPath);
  mkdirSync(server.configPath);
  assert.deepEqual(code(await server.post("lan", { revision, interface: null })), [409, "config-unreadable"]);
  assert.ok(!server.received().includes("secret-text"));
});

test("a config file that was not there is created", async (t) => {
  const server = await start(t, null);

  const answer = await server.change("folders/add", { path: repos });

  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual(answer.body.folders, [{ path: repos, problem: null }]);
  assert.deepEqual(server.file(), { roots: [repos], devices: [] });
});

test("a file that is gone is not made again", async (t) => {
  const server = await start(t, { roots: [], devices: [{ name: "3ds", keyHash: KEY_HASH }] });
  const { revision } = await server.state();
  rmSync(server.configPath);

  assert.deepEqual(code(await server.post("folders/add", { revision, path: repos })), [409, "config-changed"]);
  assert.ok(!existsSync(server.configPath));
});

test("folders are checked, added as they are written and removed", async (t) => {
  t.mock.method(console, "warn", () => {});
  const link = join(temp.path, "link");
  symlinkSync(repos, link);
  const gone = join(temp.path, "gone");
  const server = await start(t, { roots: [gone], devices: [] });

  // HOME is the temporary folder
  assert.deepEqual((await server.post("folders/check", { path: "~/repos/" })).body, { path: repos, repos: 2 });
  assert.deepEqual((await server.post("folders/check", { path: empty })).body, { path: empty, repos: 0 });
  assert.deepEqual((await server.state()).folders, [{ path: gone, problem: "Not found" }]);

  assert.equal((await server.change("folders/add", { path: `${link}/` })).status, 200);
  assert.deepEqual(server.file().roots, [gone, link]);
  assert.deepEqual(code(await server.change("folders/add", { path: `${link}/.` })), [409, "folder-exists"]);

  for (const [path, expected] of [
    [join(temp.path, "gone"), "not-a-folder"], [join(app1, "..", "..", "nothing"), "not-a-folder"],
    ["repos", "invalid-path"], ["", "invalid-path"], [`${repos}\0x`, "invalid-request"], [7, "invalid-request"],
  ] as const) {
    assert.deepEqual(code(await server.post("folders/check", { path })), [400, expected], String(path));
    assert.deepEqual(code(await server.change("folders/add", { path })), [400, expected], String(path));
  }

  assert.equal((await server.change("folders/remove", { path: gone })).status, 200);
  assert.deepEqual(server.file().roots, [link]);
  assert.deepEqual(code(await server.change("folders/remove", { path: gone })), [404, "unknown-folder"]);
});

test("a permission and a removal count in the next request of the device", async (t) => {
  const server = await start(t, { roots: [repos], devices: [{ name: "3ds", keyHash: KEY_HASH }] });
  const api = await startTestServer([repos], new GitRunner(), { devices: server.devices });
  t.after(() => api.close());
  const ask = async () => {
    const res = await fetch(`${api.baseUrl}/api/repos`, { headers: { Authorization: `Bearer ${KEY}` } });
    return { status: res.status, body: (await res.json()) as { canWrite: boolean; repos: { canWrite: boolean }[] } };
  };
  const id = (await server.state()).devices[0].id;
  assert.equal((await ask()).body.canWrite, false);

  await server.change("devices/write", { id, write: [web] });
  assert.deepEqual((await ask()).body.repos.map(({ canWrite }) => canWrite), [false, true]);

  await server.change("devices/remove", { id });
  assert.equal((await ask()).status, 401);
});

test("the local network is turned on in a card of this PC, and off", async (t) => {
  const server = await start(t, { roots: [], devices: [], lan: { interface: "test9", port: 9000 } });

  // The same card, also if it has no address now, keeps its port
  assert.equal((await server.change("lan", { interface: "test9" })).status, 200);
  assert.deepEqual(server.file().lan, { interface: "test9", port: 9000 });
  assert.deepEqual(code(await server.change("lan", { interface: "test8" })), [400, "unknown-interface"]);
  for (const card of [undefined, 7, ["test0"]]) {
    assert.deepEqual(code(await server.change("lan", { interface: card })), [400, "invalid-request"]);
  }

  let answer = await server.change("lan", { interface: "test1" });
  assert.equal(answer.body.lan.address, "10.0.0.5");
  assert.deepEqual(server.file().lan, { interface: "test1" });

  answer = await server.change("lan", { interface: null });
  assert.equal(answer.body.lan, null);
  assert.deepEqual(server.file(), { roots: [], devices: [] });
});

test("the folder window answers with the path, and says why it can't", async (t) => {
  let result: DialogResult = { status: "done", path: repos };
  const server = await start(t, null, {
    folderDialog: { isAvailable: () => false, choose: async () => result },
  });
  assert.equal((await server.state()).canChooseFolder, false);

  assert.deepEqual((await server.post("folders/choose", {})).body, { path: repos });
  result = { status: "done", path: null };
  assert.deepEqual((await server.post("folders/choose", {})).body, { path: null });
  result = { status: "unavailable" };
  assert.deepEqual(code(await server.post("folders/choose", {})), [409, "no-dialog"]);
  result = { status: "failed" };
  assert.deepEqual(code(await server.post("folders/choose", {})), [500, "dialog-failed"]);
});

test("one folder window at a time, closed when the page stops waiting", { timeout: 5_000 }, async (t) => {
  let signal: AbortSignal | undefined;
  let answer: (result: DialogResult) => void;
  const server = await start(t, null, {
    folderDialog: {
      isAvailable: () => true,
      choose: (own) => {
        signal = own;
        return new Promise((resolve) => (answer = resolve));
      },
    },
  });
  const abort = new AbortController();
  const first = server.post("folders/choose", {}, abort.signal);
  while (!signal) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.deepEqual(code(await server.post("folders/choose", {})), [409, "busy"]);

  abort.abort();
  await assert.rejects(first);
  while (!signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  answer!({ status: "done", path: null });
});

test("the changes need the session and the page itself", async (t) => {
  const server = await start(t, null);
  const origin = new URL(server.baseUrl).origin;

  for (const path of [
    "devices/write", "devices/remove", "folders/check", "folders/add", "folders/remove", "folders/choose", "lan",
  ]) {
    const noSession = await fetch(`${server.baseUrl}/${path}`, { method: "POST", headers: { Origin: origin }, body: "{" });
    assert.equal(noSession.status, 401, path);
    const noOrigin = await fetch(`${server.baseUrl}/${path}`, { method: "POST" });
    assert.equal(noOrigin.status, 403, path);
  }
  assert.ok(!existsSync(server.configPath));
});
