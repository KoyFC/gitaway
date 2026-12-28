import assert from "node:assert/strict";
import { createECDH, createHash, createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { type AddressInfo, connect, createServer } from "node:net";
import { type TestContext, test } from "node:test";
import { deriveSecrets } from "#contexts/devices/application/pairing.js";
import { PAIR_LIMITS, type PairingEnd, type PairingOptions, startPairing } from "#utils/pairing-server.js";

// The network is made up of loopback addresses: 127.0.0.x is in it, and 127.0.1.x is not
const NETWORK = { address: "127.0.0.1", netmask: "255.255.255.0" };
const PC_NAME = "Desktop";
const LABEL = "gitaway pair v1 ";

// The console, written apart from the code that is tested
const sha = (...data: (string | Buffer)[]) => createHash("sha256").update(Buffer.concat(data.map((d) => Buffer.from(d)))).digest();
const hmac = (key: Buffer, ...data: (string | Buffer)[]) =>
  createHmac("sha256", key).update(Buffer.concat(data.map((d) => Buffer.from(d)))).digest();

function makeKeys() {
  const ecdh = createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  const nonce = randomBytes(16);
  return { ecdh, publicKey, nonce, commitment: sha(`${LABEL}commit`, publicKey, nonce) };
}

const m1 = (commitment: Buffer) => Buffer.concat([Buffer.from("GTWY\x01\x05", "latin1"), commitment]);

async function sleep(ms = 50): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function getFreePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

async function getFreeUdpPort(): Promise<number> {
  const socket = createSocket("udp4").bind(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  return port;
}

async function start(t: TestContext, options: Partial<PairingOptions> = {}) {
  const port = options.port ?? (await getFreePort());
  const discovery = options.discovery ?? { host: "127.0.0.1", port: await getFreeUdpPort() };
  const messages: string[] = [];
  const pairing = startPairing({
    address: NETWORK.address,
    getNetworks: () => [NETWORK],
    pcName: PC_NAME,
    limits: { ...PAIR_LIMITS, newConnectionsPerSecond: { perSource: 100, total: 100 } },
    log: (message) => messages.push(message),
    ...options,
    port,
    discovery,
  });
  t.after(pairing.close);
  let end: PairingEnd | undefined;
  void pairing.ended.then((value) => (end = value));
  // Until both sockets are open
  while (messages.length < 2 && !end) {
    await sleep(5);
  }

  return { pairing, port, udpPort: discovery.port, messages };
}

// A connection whose bytes can be read by their number
async function open(port: number, from = "127.0.0.2") {
  const socket = connect({ port, host: NETWORK.address, localAddress: from }).on("error", () => {});
  let received = Buffer.alloc(0);
  let isClosed = false;
  socket.on("data", (chunk) => (received = Buffer.concat([received, chunk])));
  socket.on("close", () => (isClosed = true));
  await once(socket, "connect");
  // So that each write is sent on its own
  socket.setNoDelay();

  // The next bytes, or undefined if it is closed before they come
  async function read(length: number): Promise<Buffer | undefined> {
    while (received.length < length && !isClosed) {
      await sleep(5);
    }
    if (received.length < length) {
      return;
    }
    const bytes = received.subarray(0, length);
    received = received.subarray(length);
    return bytes;
  }

  async function closed(): Promise<void> {
    while (!isClosed) {
      await sleep(5);
    }
  }

  return { socket, read, closed, isClosed: () => isClosed, write: (data: Buffer) => socket.write(data) };
}

// Up to M3, after which the console shows its PIN
async function exchange(port: number, from?: string) {
  const connection = await open(port, from);
  const keys = makeKeys();
  connection.write(m1(keys.commitment));
  const answer = await connection.read(81);
  assert.ok(answer, "no M2");
  const pcPublic = answer.subarray(0, 65);
  const pcNonce = answer.subarray(65);
  assert.equal(pcPublic[0], 4);
  connection.write(Buffer.concat([keys.publicKey, keys.nonce]));

  const transcript = sha(`${LABEL}transcript`, keys.publicKey, keys.nonce, pcPublic, pcNonce);
  const root = hmac(keys.ecdh.computeSecret(pcPublic), `${LABEL}root`, transcript);
  const pin = String(hmac(root, `${LABEL}pin`).readBigUInt64BE() % 1_000_000n).padStart(6, "0");
  await sleep();

  return { ...connection, root, pin, pcPublic, pcNonce };
}

const wrongPin = (...pins: string[]) => ["000000", "000001", "000002"].find((pin) => !pins.includes(pin))!;

function query(nonce = randomBytes(16)): Buffer {
  return Buffer.concat([Buffer.from("GTWY\x01\x03", "latin1"), nonce, Buffer.alloc(106)]);
}

// The answer to a query sent from an address, or undefined if none comes
async function ask(udpPort: number, packet: Buffer, from = "127.0.0.2"): Promise<Buffer | undefined> {
  const socket = createSocket("udp4").bind(0, from);
  await once(socket, "listening");
  const answer = once(socket, "message", { signal: AbortSignal.timeout(150) });
  socket.send(packet, udpPort, "127.0.0.1");
  try {
    return (await answer)[0] as Buffer;
  } catch {
    return undefined;
  } finally {
    socket.close();
  }
}

test("a console finds the PC, pairs with the PIN and gets the key", { timeout: 5_000 }, async (t) => {
  const { pairing, port, udpPort } = await start(t);
  const nonce = randomBytes(16);
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  assert.deepEqual(
    await ask(udpPort, query(nonce)),
    Buffer.concat([Buffer.from("GTWY\x01\x04", "latin1"), portBytes, nonce, Buffer.from([7]), Buffer.from(PC_NAME)]),
  );
  // Without a console, no attempt is used up
  for (let i = 0; i < 5; i++) {
    assert.equal(pairing.enterPin("000000"), "none");
  }

  const device = await exchange(port);
  const other = await exchange(port, "127.0.0.3");
  assert.equal(pairing.enterPin(device.pin), "accepted");

  const mac = hmac(device.root, `${LABEL}pc`, Buffer.from([7]), PC_NAME);
  assert.deepEqual(await device.read(40), Buffer.concat([Buffer.from([7]), Buffer.from(PC_NAME), mac]));
  await other.closed();
  assert.equal(await ask(udpPort, query()), undefined);
  // No longer listening
  await assert.rejects(open(port), /ECONNREFUSED/);
  assert.equal(pairing.enterPin(device.pin), "none");

  device.write(hmac(device.root, `${LABEL}device`));

  assert.equal(await pairing.waitForDevice(), hmac(device.root, `${LABEL}key`).toString("hex"));
  assert.deepEqual(await pairing.ended, { reason: "paired" });
  await device.closed();
});

test("messages can come in parts", { timeout: 5_000 }, async (t) => {
  const { pairing, port } = await start(t);
  const connection = await open(port);
  const keys = makeKeys();
  for (const part of [m1(keys.commitment).subarray(0, 3), m1(keys.commitment).subarray(3)]) {
    connection.write(part);
    await sleep(10);
  }
  assert.ok(await connection.read(81));
  const m3 = Buffer.concat([keys.publicKey, keys.nonce]);
  for (const part of [m3.subarray(0, 1), m3.subarray(1, 70), m3.subarray(70)]) {
    connection.write(part);
    await sleep(10);
  }
  await sleep();

  assert.notEqual(pairing.enterPin("000000"), "none");
});

test("anything out of place closes the connection, and no PIN is asked for it", { timeout: 10_000 }, async (t) => {
  const { pairing, port } = await start(t);
  const keys = makeKeys();
  const badPoint = Buffer.from(keys.publicKey);
  badPoint[64]! ^= 1;

  // What is sent in M1, and then in M3 if M2 comes
  const cases: [string, Buffer, Buffer?][] = [
    ["wrong header", Buffer.concat([Buffer.from("GTWY\x01\x01", "latin1"), keys.commitment])],
    ["a byte more in M1", Buffer.concat([m1(keys.commitment), Buffer.alloc(1)])],
    ["M3 before M2", Buffer.concat([m1(keys.commitment), keys.publicKey, keys.nonce])],
    ["another key than committed", m1(keys.commitment), Buffer.concat([makeKeys().publicKey, keys.nonce])],
    ["another nonce than committed", m1(keys.commitment), Buffer.concat([keys.publicKey, randomBytes(16)])],
    ["a point outside the curve", m1(sha(`${LABEL}commit`, badPoint, keys.nonce)), Buffer.concat([badPoint, keys.nonce])],
    ["a byte more in M3", m1(keys.commitment), Buffer.concat([keys.publicKey, keys.nonce, Buffer.alloc(1)])],
  ];
  for (const [name, first, second] of cases) {
    const connection = await open(port);
    connection.write(first);
    if (second) {
      assert.ok(await connection.read(81), name);
      connection.write(second);
    }
    await connection.closed();
    assert.equal(pairing.enterPin("000000"), "none", name);
  }

  // Once it is waiting for the PIN
  const talkative = await exchange(port);
  talkative.write(Buffer.alloc(1));
  await talkative.closed();
  assert.equal(pairing.enterPin(talkative.pin), "none");
});

test("a console that leaves is not accepted", { timeout: 5_000 }, async (t) => {
  const { pairing, port } = await start(t);
  const gone = await exchange(port);
  gone.socket.destroy();
  await sleep();

  assert.equal(pairing.enterPin(gone.pin), "none");
});

test("after the right PIN, only a right M5 gives the key", { timeout: 10_000 }, async (t) => {
  const m5s: [string, ((root: Buffer) => Buffer) | undefined][] = [
    ["wrong", () => randomBytes(32)],
    ["too long", (root) => Buffer.concat([hmac(root, `${LABEL}device`), Buffer.alloc(1)])],
    ["left before it", undefined],
  ];
  for (const [name, m5] of m5s) {
    const { pairing, port } = await start(t);
    const device = await exchange(port);
    assert.equal(pairing.enterPin(device.pin), "accepted");
    assert.ok(await device.read(40));

    if (m5) {
      device.write(m5(device.root));
    } else {
      device.socket.destroy();
    }

    assert.equal(await pairing.waitForDevice(), null, name);
    assert.deepEqual(await pairing.ended, { reason: "lost" }, name);
    await device.closed();
  }
});

test("someone in the middle gives a PIN that is not the one of the console", { timeout: 5_000 }, async (t) => {
  const { pairing, port } = await start(t);
  // Who is in the middle pairs with the PC as if it was the console. A second time too, to
  // have two PINs that can be accepted.
  const withPc = [await exchange(port), await exchange(port)];
  // And answers the console as if it was the PC, with its own key and nonce
  const console_ = makeKeys();
  const fakePc = makeKeys();
  const transcript = sha(`${LABEL}transcript`, console_.publicKey, console_.nonce, fakePc.publicKey, fakePc.nonce);
  const root = hmac(console_.ecdh.computeSecret(fakePc.publicKey), `${LABEL}root`, transcript);
  const consolePin = String(hmac(root, `${LABEL}pin`).readBigUInt64BE() % 1_000_000n).padStart(6, "0");
  assert.ok(!withPc.some(({ pin }) => pin === consolePin));

  // The user types what the console shows
  assert.equal(pairing.enterPin(consolePin), "wrong");

  // No M4 for who is in the middle
  pairing.close();
  for (const connection of withPc) {
    assert.equal(await connection.read(1), undefined);
  }
});

test("the third wrong PIN ends it", { timeout: 5_000 }, async (t) => {
  const { pairing, port } = await start(t);
  const device = await exchange(port);
  const wrong = wrongPin(device.pin);

  assert.equal(pairing.enterPin(wrong), "wrong");
  assert.equal(pairing.enterPin(wrong), "wrong");
  assert.ok(!device.isClosed());
  assert.equal(pairing.enterPin(wrong), "wrong");

  assert.equal(pairing.enterPin(device.pin), "none");
  assert.equal(await pairing.waitForDevice(), null);
  assert.deepEqual(await pairing.ended, { reason: "attempts" });
  await device.closed();
});

test("two consoles with the same PIN are both closed", { timeout: 5_000 }, async (t) => {
  const { pairing, port } = await start(t, { derive: (values) => ({ ...deriveSecrets(values), pin: "123456" }) });
  const both = [await exchange(port), await exchange(port, "127.0.0.3")];

  assert.equal(pairing.enterPin("123456"), "wrong");

  await Promise.all(both.map((device) => device.closed()));
  assert.equal(pairing.enterPin("123456"), "none");
});

test("only a few connections can be open, in total and from each address", { timeout: 5_000 }, async (t) => {
  const { port } = await start(t);
  const held = [];
  for (const from of ["127.0.0.2", "127.0.0.2"]) {
    held.push(await open(port, from));
  }
  await (await open(port, "127.0.0.2")).closed();
  for (const from of ["127.0.0.3", "127.0.0.4"]) {
    held.push(await open(port, from));
  }
  await (await open(port, "127.0.0.5")).closed();
  await sleep();

  assert.ok(held.every((connection) => !connection.isClosed()));
});

test("the new connections of each second have a limit", { timeout: 5_000 }, async (t) => {
  const { port } = await start(t, { limits: { ...PAIR_LIMITS, newConnectionsPerSecond: { perSource: 1, total: 2 } } });

  const first = await open(port, "127.0.0.2");
  await (await open(port, "127.0.0.2")).closed();
  const second = await open(port, "127.0.0.3");
  await (await open(port, "127.0.0.4")).closed();

  assert.ok(!first.isClosed() && !second.isClosed());
});

test("a run has a limit of exchanges, which silent or rejected connections don't use up", { timeout: 5_000 }, async (t) => {
  const { pairing, port } = await start(t, { limits: { ...PAIR_LIMITS, sessionsPerRun: 2 } });
  for (const data of [undefined, Buffer.alloc(38), Buffer.alloc(39), undefined]) {
    const scan = await open(port);
    if (data) {
      scan.write(data);
      await scan.closed();
    } else {
      scan.socket.destroy();
    }
    await sleep(10);
  }

  const first = await exchange(port);
  const second = await exchange(port, "127.0.0.3");
  // No more of them, but those that there are can still be accepted
  const third = await open(port, "127.0.0.4");
  third.write(m1(makeKeys().commitment));
  assert.equal(await third.read(81), undefined);
  first.socket.destroy();
  await sleep();
  assert.equal(pairing.enterPin(wrongPin(second.pin)), "wrong");
  second.socket.destroy();

  assert.deepEqual(await pairing.ended, { reason: "sessions" });
  assert.equal(await pairing.waitForDevice(), null);
});

test("each step has its time", { timeout: 10_000 }, async (t) => {
  const exchangeLimits = { ...PAIR_LIMITS, exchangeTimeoutMs: 100 };
  const slow = await start(t, { limits: exchangeLimits });
  const silent = await open(slow.port);
  const halfway = await open(slow.port, "127.0.0.3");
  halfway.write(m1(makeKeys().commitment));
  const ready = await exchange(slow.port, "127.0.0.4");
  await Promise.all([silent.closed(), halfway.closed()]);
  await sleep(100);
  // The one that shows its PIN waits for the user
  assert.ok(!ready.isClosed());

  const unused = await start(t, { limits: { ...PAIR_LIMITS, pinTimeoutMs: 300 } });
  const waiting = await exchange(unused.port);
  assert.deepEqual(await unused.pairing.ended, { reason: "timeout" });
  assert.equal(await unused.pairing.waitForDevice(), null);
  await waiting.closed();

  const unsaved = await start(t, { limits: { ...PAIR_LIMITS, pinTimeoutMs: 400, saveTimeoutMs: 600 } });
  const device = await exchange(unsaved.port);
  const started = Date.now();
  assert.equal(unsaved.pairing.enterPin(device.pin), "accepted");
  assert.equal(await unsaved.pairing.waitForDevice(), null);
  assert.ok(Date.now() - started >= 550, "the time of the PIN stops with the right one");
  assert.deepEqual(await unsaved.pairing.ended, { reason: "timeout" });
  await device.closed();
});

test("closing ends everything, and can be done twice", { timeout: 5_000 }, async (t) => {
  const { pairing, port, udpPort } = await start(t);
  const device = await exchange(port);

  pairing.close();
  pairing.close();

  assert.equal(await pairing.waitForDevice(), null);
  assert.deepEqual(await pairing.ended, { reason: "closed" });
  await device.closed();
  await sleep();
  const tcp = createServer().listen(port, NETWORK.address);
  await once(tcp, "listening");
  tcp.close();
  const udp = createSocket("udp4").bind(udpPort, "127.0.0.1");
  await once(udp, "listening");
  udp.close();
});

test("a port in use ends it", { timeout: 5_000 }, async (t) => {
  const tcp = createServer().listen(0, "127.0.0.1");
  await once(tcp, "listening");
  const udp = createSocket("udp4").bind(0, "127.0.0.1");
  await once(udp, "listening");
  t.after(() => {
    tcp.close();
    udp.close();
  });

  const busyTcp = await start(t, { port: (tcp.address() as AddressInfo).port });
  assert.deepEqual(await busyTcp.pairing.ended, { reason: "listen", code: "EADDRINUSE" });
  const busyUdp = await start(t, { discovery: { host: "127.0.0.1", port: udp.address().port } });
  assert.deepEqual(await busyUdp.pairing.ended, { reason: "listen", code: "EADDRINUSE" });
  assert.equal(await busyUdp.pairing.waitForDevice(), null);
});

test("what is outside the network gets nothing", { timeout: 5_000 }, async (t) => {
  const { port, udpPort } = await start(t);

  await (await open(port, "127.0.1.2")).closed();
  assert.equal(await ask(udpPort, query(), "127.0.1.2"), undefined);
});

test("only an exact query is answered, once, with less than it sent", { timeout: 5_000 }, async (t) => {
  const { udpPort } = await start(t, { pcName: "é".repeat(48) });
  const nonce = randomBytes(16);
  const padded = query();
  padded[127] = 1;

  const answer = await ask(udpPort, query(nonce));
  assert.equal(answer?.length, 121);
  assert.equal(await ask(udpPort, query(nonce)), undefined);
  for (const packet of [query().subarray(0, 127), Buffer.concat([query(), Buffer.alloc(1)]), padded,
    query().fill(1, 5, 6), query().subarray(0, 22)]) {
    assert.equal(await ask(udpPort, packet), undefined);
  }
});

test("the queries of each second have a limit", { timeout: 5_000 }, async (t) => {
  const { udpPort } = await start(t, { limits: { ...PAIR_LIMITS, queriesPerSecond: { perSource: 2, total: 3 } } });

  const answers = [];
  for (const from of ["127.0.0.2", "127.0.0.2", "127.0.0.2", "127.0.0.3", "127.0.0.4"]) {
    answers.push((await ask(udpPort, query(), from)) !== undefined);
  }

  assert.deepEqual(answers, [true, true, false, true, false]);
});

test("a longer name than the console takes is not accepted", () => {
  assert.throws(
    () => startPairing({ address: NETWORK.address, getNetworks: () => [NETWORK], pcName: "x".repeat(97) }),
    /96 bytes/,
  );
});
