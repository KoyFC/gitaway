import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, connect } from "node:net";
import { after, test } from "node:test";
import { connect as connectTls } from "node:tls";
import { createSecureServer, createServer } from "#utils/create-server.js";

const timeouts = { headersTimeout: 100, requestTimeout: 200, connectionsCheckingInterval: 20 };
const server = createServer((_req, res) => res.end("ok"), timeouts).listen(0, "127.0.0.1");
await once(server, "listening");
const { port } = server.address() as AddressInfo;
after(() => {
  server.close();
  server.closeAllConnections();
});

test("a client that never ends its headers is disconnected", { timeout: 5_000 }, async () => {
  const socket = connect(port, "127.0.0.1");
  socket.write("GET / HTTP/1.1\r\nHost: x\r\n");

  assert.match((await socket.toArray()).join(""), /^HTTP\/1.1 408 /);
});

test("there is a limit of connections", { timeout: 5_000 }, async () => {
  server.maxConnections = 1;
  const first = connect(port, "127.0.0.1");
  await once(first, "connect");
  const second = connect(port, "127.0.0.1").on("error", () => {});
  await once(second, "close");
  first.destroy();
});

test("with TLS, a client that never ends its headers is disconnected too", { timeout: 5_000 }, async (t) => {
  const psk = randomBytes(32);
  const options = { ciphers: "ECDHE-PSK-CHACHA20-POLY1305", maxVersion: "TLSv1.2" as const, pskCallback: () => psk };
  const secure = createSecureServer(options, (_req, res) => res.end("ok"), timeouts).listen(0, "127.0.0.1");
  await once(secure, "listening");
  t.after(() => {
    secure.close();
    secure.closeAllConnections();
  });
  const socket = connectTls({
    port: (secure.address() as AddressInfo).port,
    host: "127.0.0.1",
    ciphers: options.ciphers,
    maxVersion: options.maxVersion,
    checkServerIdentity: () => undefined,
    pskCallback: () => ({ identity: "x", psk }),
  });
  socket.write("GET / HTTP/1.1\r\nHost: x\r\n");

  assert.match((await socket.toArray()).join(""), /^HTTP\/1.1 408 /);
});
