import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { SetupService } from "#contexts/setup/application/setup.service.js";
import { PAIR_LIMITS } from "#utils/pairing-server.js";
import { exchange, getFreePort, getFreeUdpPort, hmac, LABEL, NETWORK, sleep } from "#utils/test-pairing-client.js";
import { startSetupPage } from "#utils/test-page.js";
import { createTempDir } from "#utils/test-repo.js";

// Pairing from the page when the config file goes away

const temp = createTempDir();
after(() => temp.remove());

const LAN = { interface: "test0" };

// Pairs a console, with what is done to the config file just before the console saves its key
async function pair(t: TestContext, config: object | null, beforeSaving: (configPath: string) => void) {
  const port = await getFreePort();
  const page = await startSetupPage(t, temp.path, config, {}, {
    address: NETWORK.address,
    getNetworks: () => [NETWORK],
    port,
    discovery: { host: "127.0.0.1", port: await getFreeUdpPort() },
    limits: { ...PAIR_LIMITS, newConnectionsPerSecond: { perSource: 100, total: 100 } },
  });
  const begun = await page.change("pairing/start", { name: "3ds", write: false, replace: false });
  assert.equal(begun.status, 200, JSON.stringify(begun.body));
  // Until it listens
  await sleep();
  const device = await exchange(port);
  assert.deepEqual((await page.post("pairing/pin", { pin: device.pin })).body, { result: "accepted" });
  assert.ok(await device.read(1 + Buffer.byteLength("My PC") + 32));

  beforeSaving(page.configPath);
  device.write(hmac(device.root, `${LABEL}device`));
  let state = (await page.state()).pairing;
  while (state.step === "accepted") {
    await sleep(5);
    state = (await page.state()).pairing;
  }
  return { ...page, state, keyHash: hashDeviceKey(hmac(device.root, `${LABEL}key`).toString("hex")) };
}

test("a config deleted while pairing is not written again", { timeout: 10_000 }, async (t) => {
  const old = { name: "old", keyHash: "cd".repeat(32) };
  const config = { roots: [temp.path], devices: [old], lan: LAN };

  const server = await pair(t, config, (path) => rmSync(path));

  assert.deepEqual(server.state, {
    step: "failed", message: "The config file is gone. Put it back first. Then pair again, and replace this PC on the console",
  });
  assert.equal(existsSync(server.configPath), false);
  // The server keeps what it had
  assert.deepEqual(server.devices, [old]);
});

test("without a config file from the start, a change creates it", (t) => {
  const configPath = join(temp.path, "none.json");
  const service = new SetupService({
    configPath,
    pcName: "My PC",
    getApplied: () => ({ config: { roots: [], devices: [] }, text: null }),
    checkConfig: () => {},
    getLanProblems: () => [],
    locationRepository: new RepoLocationFilesystemRepository([]),
    commitRepository: new DeviceCommitFileRepository(join(temp.path, "commits.jsonl")),
  });

  service.update((config) => ({ ...config, roots: [temp.path] }));

  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { roots: [temp.path], devices: [] });
});
