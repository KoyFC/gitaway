import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { PAIR_LIMITS } from "#utils/pairing-server.js";
import { exchange, getFreePort, getFreeUdpPort, hmac, LABEL, NETWORK, sleep, wrongPin } from "#utils/test-pairing-client.js";
import { startSetupPage } from "#utils/test-page.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";

// The whole pairing from the page, with the console of the tests, in loopback addresses

const temp = createTempDir();
after(() => temp.remove());
const repos = join(temp.path, "repos");
const app = new TestRepo(join(repos, "app")).path;

const OLD_HASH = "cd".repeat(32);
const LAN = { interface: "test0" };

async function start(t: TestContext, config: object = { roots: [repos], devices: [], lan: LAN }, pinTimeoutMs?: number) {
  const port = await getFreePort();
  const page = await startSetupPage(t, temp.path, config, {}, {
    address: NETWORK.address,
    getNetworks: () => [NETWORK],
    port,
    discovery: { host: "127.0.0.1", port: await getFreeUdpPort() },
    limits: {
      ...PAIR_LIMITS,
      newConnectionsPerSecond: { perSource: 100, total: 100 },
      ...(pinTimeoutMs !== undefined && { pinTimeoutMs }),
    },
  });

  const begin = (choice: object = {}) =>
    page.change("pairing/start", { name: "3ds", write: false, replace: false, ...choice });
  const pairing = async () => (await page.state()).pairing;

  // Once the run is not in that step any more
  async function waitPast(step: string) {
    let state = await pairing();
    while (state.step === step) {
      await sleep(5);
      state = await pairing();
    }
    return state;
  }

  // What the console does, up to the answer to the right PIN
  async function connect() {
    // Until it listens
    await sleep();
    const device = await exchange(port);
    const answer = await page.post("pairing/pin", { pin: `${device.pin.slice(0, 3)} ${device.pin.slice(3)}` });
    assert.deepEqual(answer.body, { result: "accepted" });
    assert.ok(await device.read(1 + Buffer.byteLength("My PC") + 32));
    const key = hmac(device.root, `${LABEL}key`).toString("hex");
    // It says that it saved the key
    const save = () => device.write(hmac(device.root, `${LABEL}device`));
    return { ...device, key, save };
  }

  return { ...page, port, begin, pairing, waitPast, connect };
}

const code = ({ status, body }: { status: number; body: any }) => [status, body.code];

test("a console is paired from the page, and can ask at once", { timeout: 10_000 }, async (t) => {
  let printed = "";
  for (const method of ["log", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => (printed += args.join(" ")));
  }
  const server = await start(t);

  const begun = await server.begin({ write: [app] });
  assert.equal(begun.status, 200, JSON.stringify(begun.body));
  const { step, name, endsAt } = begun.body.pairing;
  assert.deepEqual([step, name], ["waiting", "3ds"]);
  assert.ok(endsAt > Date.now() + PAIR_LIMITS.pinTimeoutMs - 5_000);
  // Without a console, which is not a failure
  assert.deepEqual((await server.post("pairing/pin", { pin: "000000" })).body, { result: "none" });
  for (const pin of ["12345", "abcdef", 123456, undefined]) {
    assert.deepEqual(code(await server.post("pairing/pin", { pin })), [400, "invalid-pin"], String(pin));
  }

  const device = await server.connect();
  assert.equal((await server.pairing()).step, "accepted");
  assert.deepEqual(code(await server.post("pairing/pin", { pin: device.pin })), [409, "not-waiting"]);
  device.save();

  assert.deepEqual(await server.waitPast("accepted"), { step: "paired", name: "3ds", asked: "3ds" });
  const keyHash = hashDeviceKey(device.key);
  assert.deepEqual(server.file().devices, [{ name: "3ds", keyHash, write: [app] }]);
  // Applied too, not only written
  assert.deepEqual(server.devices, [{ name: "3ds", keyHash, write: [app] }]);
  for (const hidden of [device.key, keyHash, device.pin]) {
    assert.ok(!server.received().includes(`"${hidden}"`) && !printed.includes(hidden), printed);
  }
  assert.ok(!server.received().includes(device.key) && !server.received().includes(keyHash));

  // Forgotten once it is dismissed
  assert.deepEqual((await server.post("pairing/cancel", {})).body.pairing, { step: "idle" });
});

test("a key is only replaced with the agreement, keeping what is not known", { timeout: 10_000 }, async (t) => {
  const old = { name: "3ds", keyHash: OLD_HASH, note: "kept", write: ["/gone/repo"] };
  const server = await start(t, { roots: [repos], devices: [old], lan: LAN });

  assert.deepEqual(code(await server.begin()), [409, "name-taken"]);
  // The list that it had can stay, also what is not found now
  assert.equal((await server.begin({ replace: true, write: ["/gone/repo", app] })).status, 200);
  const device = await server.connect();
  device.save();

  assert.equal((await server.waitPast("accepted")).step, "paired");
  assert.deepEqual(server.file().devices, [{ ...old, keyHash: hashDeviceKey(device.key), write: ["/gone/repo", app] }]);
});

test("what changed while pairing is kept, and a taken name gets another one", { timeout: 10_000 }, async (t) => {
  const server = await start(t);
  // With nothing to replace, a device that is added meanwhile is not replaced
  await server.begin({ replace: true });
  const added = { name: "3ds", keyHash: OLD_HASH };
  writeFileSync(server.configPath, JSON.stringify({ roots: [], devices: [added], lan: LAN, other: "kept" }));

  const device = await server.connect();
  device.save();

  assert.deepEqual(await server.waitPast("accepted"), { step: "paired", name: "3ds-2", asked: "3ds" });
  assert.deepEqual(server.file(), {
    roots: [], devices: [added, { name: "3ds-2", keyHash: hashDeviceKey(device.key) }], lan: LAN, other: "kept",
  });
});

test("a file that can't be used when the key arrives is left as it is", { timeout: 10_000 }, async (t) => {
  const server = await start(t);
  await server.begin();
  const device = await server.connect();
  writeFileSync(server.configPath, `{"secret-text"`);
  device.save();

  const state = await server.waitPast("accepted");

  assert.deepEqual(state, {
    step: "failed",
    message: "The config file is not valid JSON. Fix the config file first. "
      + "Then pair again, and replace this PC on the console",
  });
  assert.equal(readFileSync(server.configPath, "utf8"), `{"secret-text"`);
});

test("three wrong PINs end it", { timeout: 10_000 }, async (t) => {
  const server = await start(t);
  await server.begin();
  await sleep();
  const device = await exchange(server.port);

  for (let i = 0; i < 3; i++) {
    assert.deepEqual((await server.post("pairing/pin", { pin: wrongPin(device.pin) })).body, { result: "wrong" });
  }

  assert.deepEqual(await server.waitPast("waiting"), { step: "failed", message: "Too many wrong PINs. Nothing was saved" });
  await device.closed();
  assert.equal((await server.begin()).status, 200);
});

test("cancelling closes the run, and another one can start", { timeout: 10_000 }, async (t) => {
  const server = await start(t);
  await server.begin();
  await sleep();
  const device = await exchange(server.port);

  assert.deepEqual((await server.post("pairing/cancel", {})).body.pairing, { step: "idle" });
  await device.closed();
  assert.equal((await server.begin({ name: "phone" })).status, 200);
  await sleep();
  // The end of the first one does not change the second
  assert.equal((await server.pairing()).name, "phone");
  assert.deepEqual(server.file().devices, []);
});

test("only one run at a time, also while it starts", { timeout: 10_000 }, async (t) => {
  const server = await start(t);
  const { revision } = await server.state();
  const body = { revision, name: "3ds", write: [app], replace: false };

  const answers = await Promise.all([server.post("pairing/start", body), server.post("pairing/start", body)]);

  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(answers.find(({ status }) => status === 409)!.body.code, "pairing-busy");
  assert.deepEqual(code(await server.begin()), [409, "pairing-busy"]);
});

test("a port in use and the end of its time are said", { timeout: 10_000 }, async (t) => {
  const slow = await start(t, undefined, 100);
  await slow.begin();
  assert.deepEqual(await slow.waitPast("waiting"), { step: "failed", message: "The time to pair ran out. Nothing was saved" });

  const busy = await start(t);
  const other = createServer().listen(busy.port, NETWORK.address);
  await once(other, "listening");
  t.after(() => other.close());
  assert.equal((other.address() as AddressInfo).port, busy.port);
  await busy.begin();

  assert.deepEqual(await busy.waitPast("waiting"), {
    step: "failed", message: `Port 8422 is in use. Is "npm run pair" running?`,
  });
});

test("what is asked is checked before anything is opened", async (t) => {
  const server = await start(t, { roots: [repos], devices: [] });
  assert.deepEqual(code(await server.begin()), [409, "lan-off"]);
  await server.change("lan", { interface: "test1" });
  writeFileSync(server.configPath, JSON.stringify({ roots: [repos], devices: [], lan: { interface: "test9" } }));
  // The revision of what the page showed before
  assert.deepEqual(code(await server.begin()), [409, "config-changed"]);

  for (const [choice, expected] of [
    [{ name: "my console" }, "invalid-name"], [{ name: "" }, "invalid-name"], [{ name: 7 }, "invalid-name"],
    [{ write: "yes" }, "invalid-request"], [{ replace: "yes" }, "invalid-request"],
  ] as const) {
    assert.deepEqual(code(await server.begin(choice)), [400, expected], JSON.stringify(choice));
  }
  assert.deepEqual(await server.pairing(), { step: "idle" });
});

test("a list with something else than repos is refused", async (t) => {
  const server = await start(t);
  assert.deepEqual(code(await server.begin({ write: ["/invented"] })), [400, "unknown-repo"]);
  assert.deepEqual(await server.pairing(), { step: "idle" });
  assert.equal((await server.begin()).status, 200);
});

test("stopping the server ends the run, and no other one starts", { timeout: 10_000 }, async (t) => {
  const server = await start(t);
  await server.begin();
  await sleep();
  const device = await exchange(server.port);

  server.pairingService.close();

  await device.closed();
  await server.begin();
  assert.deepEqual(await server.pairing(), { step: "idle" });
});
