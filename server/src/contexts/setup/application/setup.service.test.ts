import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import express from "express";
import { PageAccess } from "#contexts/setup/application/page-access.js";
import { PairingService } from "#contexts/setup/application/pairing.service.js";
import { SetupController } from "#contexts/setup/application/setup.controller.js";
import { SetupService, type SetupOptions } from "#contexts/setup/application/setup.service.js";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { pageRoutes } from "#routes/page.routes.js";
import { type Config, parseConfig } from "#utils/config.js";
import { createPageApp } from "#utils/create-page-app.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";

const temp = createTempDir();
after(() => temp.remove());
// The files of the page, which these tests don't look at
const pageFolder = join(temp.path, "page");
mkdirSync(pageFolder);
for (const name of ["index.html", "style.css", "main.js"]) {
  writeFileSync(join(pageFolder, name), "");
}

const KEY_HASH = "ab".repeat(32);
const OTHER_HASH = "cd".repeat(32);

const INTERFACES: NodeJS.Dict<NetworkInterfaceInfo[]> = {
  test0: [{
    address: "192.168.1.20", netmask: "255.255.255.0", family: "IPv4", internal: false,
    mac: "00:00:00:00:00:00", cidr: null,
  }],
};

// A page whose server has applied the config that is written
async function start(t: TestContext, name: string, config: object, options: Partial<SetupOptions> = {}) {
  const configPath = join(temp.path, `${name}.json`);
  const text = JSON.stringify(config);
  writeFileSync(configPath, text);
  const applied = { config: parseConfig(text) as Config, text: text as string | null };
  const commitRepository = new DeviceCommitFileRepository(join(temp.path, `${name}.jsonl`));
  let firewallChecks = 0;
  const service = new SetupService({
    configPath,
    pcName: "My PC",
    getApplied: () => applied,
    checkConfig: () => {},
    folderDialog: { isAvailable: () => false, choose: async () => ({ status: "unavailable" }) },
    getLanProblems: () => ["A problem"],
    locationRepository: new RepoLocationFilesystemRepository(applied.config.roots),
    commitRepository,
    getInterfaces: () => INTERFACES,
    isPhysical: () => true,
    findFirewall: () => {
      firewallChecks++;
      return "ufw";
    },
    ...options,
  });

  const access = new PageAccess();
  const app = createPageApp(express(), {
    folder: pageFolder, routes: pageRoutes(access, new SetupController(service, new PairingService({ setup: service, pcName: "My PC" }))),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const token = access.openSession(access.createCode())!;
  const { port } = server.address() as AddressInfo;
  // Everything that the page was told, to check what is never in it
  let received = "";

  async function get(path: string): Promise<any> {
    const res = await fetch(`http://127.0.0.1:${port}/page/api/${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.text();
    received += body;
    assert.equal(res.status, 200, body);
    return JSON.parse(body);
  }

  return { get, configPath, applied, commitRepository, received: () => received, firewallChecks: () => firewallChecks };
}

test("the state has what the server uses, without the hashes of the keys", async (t) => {
  t.mock.method(console, "warn", () => {});
  const root = join(temp.path, "state");
  mkdirSync(root);
  const file = join(temp.path, "a-file");
  writeFileSync(file, "");
  const server = await start(t, "state", {
    roots: [root, join(temp.path, "gone"), file],
    devices: [
      { name: "3ds", keyHash: KEY_HASH, write: true, note: "unknown-of-device" },
      { name: "phone", keyHash: OTHER_HASH, write: [] },
      { name: "tablet", keyHash: OTHER_HASH, write: [join(root, "app")] },
    ],
    lan: { interface: "test0", other: "unknown-of-lan" },
    secret: "unknown-of-config",
  });

  const state = await server.get("state");
  const { revision, devices, firewall, ...rest } = state;

  assert.deepEqual(rest, {
    pcName: "My PC",
    configProblem: null,
    folders: [
      { path: root, problem: null },
      { path: join(temp.path, "gone"), problem: "Not found" },
      { path: file, problem: "Not a folder" },
    ],
    lan: { interface: "test0", port: 8421, address: "192.168.1.20", problems: ["A problem"] },
    interfaces: [{ name: "test0", address: "192.168.1.20" }],
    canChooseFolder: false,
    pairing: { step: "idle" },
  });
  assert.deepEqual(devices.map(({ id, ...device }: { id: string }) => device), [
    { name: "3ds", write: true },
    { name: "phone", write: false },
    { name: "tablet", write: [join(root, "app")] },
  ]);
  // Also two with the same key have their own
  assert.equal(new Set(devices.map(({ id }: { id: string }) => id)).size, 3);
  assert.match(firewall, /^sudo ufw allow from 192\.168\.1\.0\/24 to any port 8421/);
  assert.match(revision, /^[0-9a-f]{32}$/);
  assert.deepEqual(await server.get("state"), state);
  assert.equal(server.firewallChecks(), 1);

  for (const hidden of [KEY_HASH, OTHER_HASH, "keyHash", "unknown-of"]) {
    assert.ok(!server.received().includes(hidden), hidden);
  }
  for (const hash of [KEY_HASH, OTHER_HASH]) {
    const plain = createHash("sha256").update(hash).digest("hex").slice(0, 32);
    assert.ok(!server.received().includes(plain));
  }
});

test("ids and revisions are of one run, and the revision changes with the file", async (t) => {
  const config = { roots: [], devices: [{ name: "3ds", keyHash: KEY_HASH }] };
  const first = await start(t, "first", config);
  const second = await start(t, "second", config);

  const [a, b] = [await first.get("state"), await second.get("state")];
  assert.notEqual(a.revision, b.revision);
  assert.notEqual(a.devices[0].id, b.devices[0].id);

  first.applied.text = `${first.applied.text} `;
  assert.notEqual((await first.get("state")).revision, a.revision);
});

test("without the local network there is nothing to open, and without an address neither", async (t) => {
  const off = await start(t, "lan-off", { roots: [], devices: [] });
  const state = await off.get("state");
  assert.equal(state.lan, null);
  assert.equal(state.firewall, null);

  const waiting = await start(t, "lan-waiting", { roots: [], devices: [], lan: { interface: "test1", port: 9000 } });
  const { lan, firewall } = await waiting.get("state");
  assert.deepEqual(lan, { interface: "test1", port: 9000, address: null, problems: [] });
  assert.equal(firewall, null);
  assert.equal(waiting.firewallChecks(), 0);
});

test("a file that can't be used is said, without what it has", async (t) => {
  const server = await start(t, "broken", { roots: [], devices: [{ name: "3ds", keyHash: KEY_HASH }] });
  const before = await server.get("state");

  for (const [text, problem] of [
    ['{"roots": ["secret-text"', "The config file is not valid JSON"],
    ['{"roots": ["secret-text"], "devices": []}', "roots must be a list of absolute paths"],
  ] as const) {
    writeFileSync(server.configPath, text);
    const state = await server.get("state");

    assert.deepEqual(state, { ...before, configProblem: `${problem}. The server keeps the previous one` });
    assert.ok(!server.received().includes("secret-text"));
  }

  rmSync(server.configPath);
  assert.equal((await server.get("state")).configProblem, "The config file is gone. The server keeps the previous one");
  server.applied.text = null;
  assert.equal((await server.get("state")).configProblem, null);
});

test("the repos have their path and the folder where they were found", async (t) => {
  const real = join(temp.path, "repos");
  new TestRepo(join(real, "app"));
  new TestRepo(join(real, "web", "site"));
  const server = await start(t, "repos", { roots: [real], devices: [] });

  assert.deepEqual(await server.get("repos"), {
    repos: [
      { path: join(real, "app"), name: "app", folder: real },
      { path: join(real, "web", "site"), name: "web/site", folder: real },
    ],
  });
});

test("the last 50 commits, the newest first, with only their fields", async (t) => {
  const server = await start(t, "commits", { roots: [], devices: [] });
  assert.deepEqual(await server.get("commits"), { commits: [] });
  const commit = { date: "2026-01-02T03:04:05.000Z", device: "3ds", repo: "app", branch: "main", hash: "a".repeat(40) };

  for (let i = 1; i <= 51; i++) {
    server.commitRepository.add({ ...commit, title: String(i), ...{ extra: "unknown-of-history" } });
  }
  const { commits } = await server.get("commits");

  assert.equal(commits.length, 50);
  assert.deepEqual(commits[0], { ...commit, title: "51" });
  assert.equal(commits[49].title, "2");
  assert.ok(!server.received().includes("unknown-of"));
});
