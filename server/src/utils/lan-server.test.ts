import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { RequestListener } from "node:http";
import { type AddressInfo, connect as connectTcp, createServer as createTcpServer } from "node:net";
import { after, test } from "node:test";
import { connect as connectTls } from "node:tls";
import express from "express";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { derivePsk, derivePskIdentity } from "#contexts/devices/application/lan-secrets.js";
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

// A main server with its local network one, as index.ts starts them
async function start(options: Partial<LanOptions> = {}, listener: RequestListener = (_req, res) => res.end("main")) {
  const port = options.lan?.port ?? (await getFreePort());
  const messages: string[] = [];
  const main = createServer(listener).listen(0, "127.0.0.1");
  await once(main, "listening");
  startLanServer(main, {
    devices,
    dependencies,
    getNetworks: () => [NETWORK],
    limits: { ...LAN_LIMITS, newConnectionsPerSecond: { perSource: 100, total: 100 } },
    checkIntervalMs: 20,
    log: (message) => messages.push(message),
    ...options,
    lan: { interface: "test0", port },
  });

  function close(): void {
    main.close();
    main.closeAllConnections();
  }

  return { main, port, messages, close };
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
  await until(() => lan.messages.length > 0);
  assert.deepEqual(lan.messages, [`Answering on the local network (test0, TCP port ${lan.port})`]);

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
  await until(() => lan.messages.length === 2);
  assert.equal(await request(lan.port, key, key), "200");
  networks = [];
  await until(() => lan.messages.length === 3);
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

  assert.deepEqual(lan.messages, [`Local network: can't listen on TCP port ${port} (EADDRINUSE). Trying again`]);
  const { port: mainPort } = lan.main.address() as AddressInfo;
  assert.equal(await (await fetch(`http://127.0.0.1:${mainPort}/`)).text(), "main");

  other.close();
  await until(() => lan.messages.length === 2);
  assert.equal(await request(port, key, key), "200");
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
