import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import type { RequestListener } from "node:http";
import { type AddressInfo, connect as connectTcp, createServer as createTcpServer } from "node:net";
import { after, test } from "node:test";
import { connect as connectTls } from "node:tls";
import express from "express";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { derivePsk, derivePskIdentity } from "#contexts/devices/application/lan-secrets.js";
import { updateDevices } from "#utils/config-watcher.js";
import { createApp } from "#utils/create-app.js";
import { createServer } from "#utils/create-server.js";
import { LAN_LIMITS, type LanOptions, startLanServer } from "#utils/lan-server.js";
import { createTempDir } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

// The interface is made up of loopback addresses: 127.0.0.x is in it, and 127.0.1.x is not
const NETWORK = { address: "127.0.0.1", netmask: "255.255.255.0" };
const CIPHER = "ECDHE-PSK-CHACHA20-POLY1305";

const dir = createTempDir();
const api = await startTestServer([dir.path]);
const [key, otherKey] = [generateDeviceKey(), generateDeviceKey()];
const devices = [
  { name: "3ds", keyHash: hashDeviceKey(key) },
  { name: "phone", keyHash: hashDeviceKey(otherKey) },
];
const dependencies = { ...api.dependencies, authenticator: new DeviceAuthenticator(devices) };
after(() => {
  api.close();
  dir.remove();
});

async function getFreePort(): Promise<number> {
  const server = createTcpServer().listen(0, "127.0.0.1");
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

// A main server with its local network one, as index.ts starts them
async function start(options: Partial<LanOptions> = {}, listener: RequestListener = (_req, res) => res.end("main")) {
  const port = options.lan?.port ?? (await getFreePort());
  const messages: string[] = [];
  const main = createServer(listener).listen(0, "127.0.0.1");
  await once(main, "listening");
  const discovery = options.discovery ?? { host: "127.0.0.1", port: await getFreeUdpPort() };
  const stop = startLanServer(main, {
    devices,
    dependencies,
    getNetworks: () => [NETWORK],
    limits: { ...LAN_LIMITS, newConnectionsPerSecond: { perSource: 100, total: 100 } },
    checkIntervalMs: 20,
    discovery,
    log: (message) => messages.push(message),
    ...options,
    lan: { interface: "test0", port },
  });

  function close(): void {
    main.close();
    main.closeAllConnections();
  }

  return { main, port, udpPort: discovery.port, messages, stop, close };
}

async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function openTls(port: number, pskKey: string, { from = "127.0.0.2", psk = derivePsk(hash(pskKey)), ciphers = CIPHER } = {}) {
  const identity = derivePskIdentity(hash(pskKey), randomBytes(16));
  const socket = connectTcp({ port, host: NETWORK.address, localAddress: from });
  return connectTls({
    socket,
    ciphers,
    maxVersion: "TLSv1.2",
    checkServerIdentity: () => undefined,
    pskCallback: () => ({ identity, psk }),
  });
}

function hash(deviceKey: string): Buffer {
  return Buffer.from(hashDeviceKey(deviceKey), "hex");
}

// The status and the body of one request, or the code of the error
async function request(port: number, pskKey: string, bearer: string, options = {}, path = "/api/repos") {
  const socket = openTls(port, pskKey, options);
  try {
    await once(socket, "secureConnect");
    socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${bearer}\r\nConnection: close\r\n\r\n`);
    const answer = (await socket.setEncoding("utf8").toArray()).join("");
    return answer.slice(9, 12);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "error";
  } finally {
    socket.destroy();
  }
}

test("a device reaches the API with its key, and only with its own", { timeout: 10_000 }, async (t) => {
  const lan = await start();
  t.after(lan.close);
  await until(() => lan.messages.length === 2);
  assert.deepEqual([...lan.messages].sort(), [
    `Answering on the local network (test0, TCP port ${lan.port})`,
    `Devices can find this server on the local network (UDP port ${lan.udpPort})`,
  ]);

  assert.equal(await request(lan.port, key, key), "200");
  assert.equal(await request(lan.port, otherKey, otherKey), "200");
  assert.equal(await request(lan.port, key, otherKey), "401");
  for (const secret of [hashDeviceKey(key), derivePsk(hash(key)).toString("hex"), derivePsk(hash(key)).toString("base64url")]) {
    assert.equal(await request(lan.port, key, secret), "401");
  }
});

test("the limits are those of the main server, and each counts on its own", { timeout: 10_000 }, async (t) => {
  const lan = await start({}, createApp(express(), dependencies));
  t.after(lan.close);
  await until(() => lan.messages.some((message) => message.includes("TCP")));
  // The same address for both servers
  const from = NETWORK.address;

  const results = [];
  for (let i = 0; i < 11; i++) {
    results.push(await request(lan.port, key, "wrong", { from }));
  }
  assert.deepEqual(results, [...Array(10).fill("401"), "429"]);

  const { port } = lan.main.address() as AddressInfo;
  const ask = async (bearer: string) =>
    (await fetch(`http://127.0.0.1:${port}/api/repos`, { headers: { Authorization: `Bearer ${bearer}` } })).status;
  assert.equal(await ask("wrong"), 401);
  assert.equal(await ask(key), 200);

  const socket = openTls(lan.port, key);
  await once(socket, "secureConnect");
  socket.write("POST /api/commit HTTP/1.1\r\nHost: x\r\nContent-Length: 40000\r\n\r\n");
  assert.match((await socket.toArray()).join(""), /^HTTP\/1.1 413 /);
});

test("without the PSK there is no connection, whether the identity is known or not", { timeout: 10_000 }, async (t) => {
  const lan = await start();
  t.after(lan.close);
  await until(() => lan.messages.length > 0);

  const unknown = await request(lan.port, generateDeviceKey(), key);
  const wrongPsk = await request(lan.port, key, key, { psk: randomBytes(32) });

  assert.match(unknown, /^ERR_SSL/);
  assert.equal(unknown, wrongPsk);
  assert.match(await request(lan.port, key, key, { ciphers: "PSK-CHACHA20-POLY1305" }), /^ERR_SSL/);
});

test("only the devices of the network of the interface are let in", { timeout: 10_000 }, async (t) => {
  let network = NETWORK;
  const lan = await start({ getNetworks: () => [network] });
  t.after(lan.close);
  await until(() => lan.messages.length > 0);

  assert.equal(await request(lan.port, key, key, { from: "127.0.1.2" }), "ECONNRESET");
  assert.equal(await request(lan.port, key, key), "200");
  // Looked at in every connection
  network = { address: NETWORK.address, netmask: "255.255.255.255" };
  assert.equal(await request(lan.port, key, key), "ECONNRESET");
});

test("it waits for the interface to have an address, and says it once", { timeout: 10_000 }, async (t) => {
  let networks: typeof NETWORK[] = [];
  let checks = 0;
  const lan = await start({
    getNetworks: () => {
      checks++;
      return networks;
    },
  });
  t.after(lan.close);
  await until(() => checks > 5);

  assert.deepEqual(lan.messages, ["Local network: waiting for test0 to have a private IPv4 address"]);
  assert.equal(await request(lan.port, key, key), "ECONNREFUSED");
  networks = [NETWORK];
  await until(() => lan.messages.length === 3);
  assert.equal(await request(lan.port, key, key), "200");
  networks = [];
  await until(() => lan.messages.length === 4);
  assert.equal(await request(lan.port, key, key), "ECONNREFUSED");
});

test("a port in use is said once, leaves the main server working, and is tried again", { timeout: 10_000 }, async (t) => {
  const other = createTcpServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  const { port } = other.address() as AddressInfo;
  let checks = 0;
  const lan = await start({
    lan: { interface: "test0", port },
    getNetworks: () => {
      checks++;
      return [NETWORK];
    },
  });
  t.after(lan.close);
  await until(() => checks > 5);

  const tcpMessages = () => lan.messages.filter((message) => message.includes("TCP"));
  assert.deepEqual(tcpMessages(), [`Local network: can't listen on TCP port ${port} (EADDRINUSE). Trying again`]);
  const { port: mainPort } = lan.main.address() as AddressInfo;
  assert.equal(await (await fetch(`http://127.0.0.1:${mainPort}/`)).text(), "main");

  other.close();
  await until(() => tcpMessages().length === 2);
  assert.equal(await request(port, key, key), "200");
});

test("what can't be opened is given to onProblem, until it can", { timeout: 10_000 }, async (t) => {
  const other = createTcpServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  const { port } = other.address() as AddressInfo;
  let problems: string[] = [];
  const lan = await start({ lan: { interface: "test0", port }, onProblem: (given) => (problems = given) });
  t.after(lan.close);

  await until(() => problems.length === 1);
  assert.deepEqual(problems, [`Local network: can't listen on TCP port ${port} (EADDRINUSE). Trying again`]);

  other.close();
  await until(() => problems.length === 0);
});

test("an unfinished handshake is closed, and each address can only hold a few", { timeout: 10_000 }, async (t) => {
  const limits = { ...LAN_LIMITS, handshakeTimeoutMs: 200, connectionsPerSource: 2 };
  const lan = await start({ limits });
  t.after(lan.close);
  await until(() => lan.messages.length > 0);
  const open = () => connectTcp({ port: lan.port, host: NETWORK.address, localAddress: "127.0.0.9" }).on("error", () => {});

  const started = Date.now();
  const held = [open(), open()];
  await Promise.all(held.map((socket) => once(socket, "connect")));
  await once(open(), "close");
  assert.ok(Date.now() - started < 200, "the third one is not held");
  // Another address still gets in
  assert.equal(await request(lan.port, key, key), "200");
  await Promise.all(held.map((socket) => once(socket.resume(), "close")));
  assert.ok(Date.now() - started >= 150);
});

test("the new connections of each second have a limit", { timeout: 10_000 }, async (t) => {
  const lan = await start({ limits: { ...LAN_LIMITS, newConnectionsPerSecond: { perSource: 2, total: 3 } } });
  t.after(lan.close);
  await until(() => lan.messages.length > 0);

  const results = [];
  for (const from of ["127.0.0.2", "127.0.0.2", "127.0.0.2", "127.0.0.3", "127.0.0.4"]) {
    results.push(await request(lan.port, key, key, { from }));
  }

  assert.deepEqual(results, ["200", "200", "ECONNRESET", "200", "ECONNRESET"]);
});

test("closing the main server closes the other one and its connections", { timeout: 10_000 }, async () => {
  const lan = await start();
  await until(() => lan.messages.length > 0);
  const pending = connectTcp({ port: lan.port, host: NETWORK.address, localAddress: "127.0.0.2" }).on("error", () => {});
  await once(pending, "connect");
  const secure = openTls(lan.port, key);
  await once(secure, "secureConnect");

  lan.close();

  await Promise.all([once(pending.resume(), "close"), once(secure.resume(), "close")]);
  assert.equal(await request(lan.port, key, key), "ECONNREFUSED");
});

// The answer to a query sent from an address, or undefined if none comes
async function ask(udpPort: number, query: Buffer, from = "127.0.0.2"): Promise<Buffer | undefined> {
  const socket = createSocket("udp4").bind(0, from);
  await once(socket, "listening");
  const answer = once(socket, "message", { signal: AbortSignal.timeout(200) });
  socket.send(query, udpPort, "127.0.0.1");
  try {
    return (await answer)[0] as Buffer;
  } catch {
    return undefined;
  } finally {
    socket.close();
  }
}

function makeQuery(deviceKey: string): Buffer {
  const nonce = randomBytes(16);
  const tag = createHmac("sha256", hash(deviceKey)).update("gitaway lan v1 find").update(nonce).digest();
  return Buffer.concat([Buffer.from("GTWY\x01\x01\x01\x00", "latin1"), nonce, tag.subarray(0, 16)]);
}

test("a device that asks for this server is told the port of TLS, and nobody else is", { timeout: 10_000 }, async (t) => {
  const lan = await start();
  t.after(lan.close);
  await until(() => lan.messages.length === 2);

  const answer = await ask(lan.udpPort, makeQuery(key));
  assert.equal(answer?.length, 24);
  assert.equal(answer.readUInt16BE(6), lan.port);
  assert.equal(await ask(lan.udpPort, makeQuery(generateDeviceKey())), undefined);
  assert.equal(await ask(lan.udpPort, makeQuery(key), "127.0.1.2"), undefined);
});

test("there is no answer while TLS can't listen", { timeout: 10_000 }, async (t) => {
  const other = createTcpServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  const { port } = other.address() as AddressInfo;
  const lan = await start({ lan: { interface: "test0", port } });
  t.after(() => {
    lan.close();
    other.close();
  });
  await until(() => lan.messages.length === 2);

  assert.equal(await ask(lan.udpPort, makeQuery(key)), undefined);
});

test("a UDP port in use leaves TLS working, and is tried again", { timeout: 10_000 }, async (t) => {
  const other = createSocket("udp4").bind(0, "127.0.0.1");
  await once(other, "listening");
  const { port } = other.address();
  const lan = await start({ discovery: { host: "127.0.0.1", port } });
  t.after(lan.close);
  await until(() => lan.messages.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.ok(lan.messages.includes(`Local network: can't listen on UDP port ${port} (EADDRINUSE). Trying again`));
  assert.equal(lan.messages.length, 2);
  assert.equal(await request(lan.port, key, key), "200");

  other.close();
  await until(() => lan.messages.length === 3);
  assert.equal((await ask(port, makeQuery(key)))?.length, 24);
});

test("closing the main server closes the socket of the discovery", { timeout: 10_000 }, async () => {
  const lan = await start();
  await until(() => lan.messages.length === 2);

  lan.close();
  await new Promise((resolve) => setTimeout(resolve, 50));

  const socket = createSocket("udp4").bind(lan.udpPort, "127.0.0.1");
  await once(socket, "listening");
  socket.close();
});

// The status of one request on a connection that stays open
async function requestOn(socket: ReturnType<typeof openTls>, bearer: string): Promise<string> {
  socket.write(`GET /api/repos HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${bearer}\r\n\r\n`);
  let answer = "";
  for (;;) {
    answer += (await once(socket, "data")).join("");
    const end = answer.indexOf("\r\n\r\n");
    const length = Number(answer.match(/content-length: (\d+)/i)?.[1]);
    if (end >= 0 && answer.length >= end + 4 + length) {
      return answer.slice(9, 12);
    }
  }
}

test("the devices can change while it runs, and the open connections go on", { timeout: 10_000 }, async (t) => {
  const [keptKey, removedKey, newKey] = [generateDeviceKey(), generateDeviceKey(), generateDeviceKey()];
  const kept = { name: "kept", keyHash: hashDeviceKey(keptKey) };
  const changing = [kept, { name: "removed", keyHash: hashDeviceKey(removedKey) }];
  const lan = await start({
    devices: changing,
    dependencies: { ...api.dependencies, authenticator: new DeviceAuthenticator(changing) },
  });
  t.after(lan.close);
  await until(() => lan.messages.length === 2);
  const open = [openTls(lan.port, keptKey), openTls(lan.port, removedKey)] as const;
  t.after(() => open.forEach((socket) => socket.destroy()));
  await Promise.all(open.map((socket) => once(socket, "secureConnect")));
  open.forEach((socket) => socket.setEncoding("utf8"));
  assert.equal(await requestOn(open[0], keptKey), "200");
  assert.equal(await requestOn(open[1], removedKey), "200");

  // As read again from the file, so with other objects
  updateDevices(changing, [{ ...kept }, { name: "new", keyHash: hashDeviceKey(newKey) }]);

  assert.equal(await requestOn(open[0], keptKey), "200");
  assert.equal(await requestOn(open[1], removedKey), "401");
  assert.equal(await request(lan.port, newKey, newKey), "200");
  assert.match(await request(lan.port, removedKey, removedKey), /^ERR_SSL/);
  assert.equal((await ask(lan.udpPort, makeQuery(newKey)))?.length, 24);
  assert.equal(await ask(lan.udpPort, makeQuery(removedKey)), undefined);
});

async function assertFreePorts(port: number, udpPort: number): Promise<void> {
  const tcp = createTcpServer().listen(port, NETWORK.address);
  await once(tcp, "listening");
  tcp.close();
  const udp = createSocket("udp4").bind(udpPort, "127.0.0.1");
  await once(udp, "listening");
  udp.close();
}

test("stopping it frees its ports and leaves the main server working", { timeout: 10_000 }, async (t) => {
  const lan = await start();
  t.after(lan.close);
  await until(() => lan.messages.length === 2);
  const listeners = lan.main.listenerCount("close");

  lan.stop();
  lan.stop();
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.equal(lan.main.listenerCount("close"), listeners - 1);
  await assertFreePorts(lan.port, lan.udpPort);
  const { port } = lan.main.address() as AddressInfo;
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "main");
});

// As when the config changes twice in a row
test("stopping it before it listens leaves nothing open", { timeout: 10_000 }, async (t) => {
  const lan = await start();
  t.after(lan.close);

  lan.stop();
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.deepEqual(lan.messages, []);
  await assertFreePorts(lan.port, lan.udpPort);
});

// As when lan changes in the config
test("it can be started again on the same ports right after stopping", { timeout: 10_000 }, async (t) => {
  const lan = await start();
  t.after(lan.close);
  await until(() => lan.messages.length === 2);
  const old = openTls(lan.port, key);
  await once(old, "secureConnect");

  lan.stop();
  const messages: string[] = [];
  startLanServer(lan.main, {
    lan: { interface: "test0", port: lan.port },
    devices,
    dependencies,
    getNetworks: () => [NETWORK],
    discovery: { host: "127.0.0.1", port: lan.udpPort },
    checkIntervalMs: 20,
    log: (message) => messages.push(message),
  });

  await once(old.resume(), "close");
  await until(() => messages.filter((message) => !message.includes("can't listen")).length === 2);
  assert.equal(await request(lan.port, key, key), "200");
  assert.equal((await ask(lan.udpPort, makeQuery(key)))?.length, 24);
});

// As when the server stops: the console may be waiting to know if its commit was made
test("stopping can leave a request to be answered", { timeout: 10_000 }, async (t) => {
  let answer: (() => void) | undefined;
  const repoController = Object.create(dependencies.repoController) as typeof dependencies.repoController;
  repoController.findAll = async (_req, res) => {
    await new Promise<void>((resolve) => (answer = resolve));
    res.json({});
  };
  const lan = await start({ dependencies: { ...dependencies, repoController } });
  t.after(lan.close);
  await until(() => lan.messages.length === 2);

  const waiting = request(lan.port, key, key);
  await until(() => answer !== undefined);
  lan.stop({ keepConnections: true });
  // As the main server does when it closes, and a second stop
  lan.main.close();
  await once(lan.main, "close");
  lan.stop({ keepConnections: true });

  answer!();
  assert.equal(await waiting, "200");
  await assertFreePorts(lan.port, lan.udpPort);
});
