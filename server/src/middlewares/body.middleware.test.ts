import assert from "node:assert/strict";
import { once } from "node:events";
import { Agent, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express from "express";
import { requireWrite } from "#middlewares/auth.middleware.js";
import { limitBody, MAX_BODY_BYTES, readBody } from "#middlewares/body.middleware.js";
import { errorMiddleware } from "#middlewares/error.middleware.js";
import { sendRaw } from "#utils/test-server.js";

const app = express().use(limitBody);
app.all("/", readBody, (req, res) => {
  res.json(req.body);
});
app.post(
  "/read-only",
  (_req, res, next) => {
    res.locals.device = {};
    next();
  },
  requireWrite,
  readBody,
);
const server = app.use(errorMiddleware).listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  server.closeAllConnections();
});

async function post(body: string, headers: Record<string, string> = { "Content-Type": "application/json" }) {
  const res = await fetch(url, { method: "POST", headers, body: Buffer.from(body) });
  return { status: res.status, connection: res.headers.get("connection"), text: await res.text() };
}

const badBody = { status: 400, connection: "close", text: '{"message":"The body must be a JSON object"}' };

test("only a JSON object is accepted, and errors don't repeat what was sent", async () => {
  for (const body of ['{"a": secret', "secret", '["secret"]', "null", '"secret"', "7"]) {
    assert.deepEqual(await post(body), badBody, body);
  }
  assert.deepEqual(await post('{"a":1}', {}), badBody);
  assert.deepEqual(await post('{"a":1}', { "Content-Type": "text/plain" }), badBody);
  assert.deepEqual(await post('{"a":1}', { "Content-Type": "application/json", "Content-Encoding": "gzip" }), badBody);
});

test("the connection is reused after a valid body", async (t) => {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  async function send() {
    const req = request(url, { method: "POST", agent, headers: { "Content-Type": "application/json" } });
    req.end('{"a":"año"}');
    const [res] = (await once(req, "response")) as [IncomingMessage];
    const body = (await res.toArray()).join("");
    return { body, connection: res.headers.connection, reused: req.reusedSocket };
  }

  assert.deepEqual(await send(), { body: '{"a":"año"}', connection: undefined, reused: false });
  assert.deepEqual(await send(), { body: '{"a":"año"}', connection: undefined, reused: true });
});

test("bodies that are not allowed are rejected without reading them", { timeout: 5_000 }, async () => {
  const cases = [
    ["POST", `Content-Length: ${MAX_BODY_BYTES + 1}`, "The body is too big"],
    ["POST", "Transfer-Encoding: chunked", "Requests can't be sent in chunks"],
    ["GET", "Content-Length: 1000", "Requests can't have a body"],
    ["PUT", "Content-Length: 1000", "Requests can't have a body"],
  ];
  for (const [method, header, message] of cases) {
    // Nothing of the body is sent
    const answer = await sendRaw(url, `${method} / HTTP/1.1\r\nHost: x\r\n${header}\r\n\r\n`);

    assert.match(answer, /^HTTP\/1\.1 413 /, header);
    assert.match(answer, /^Connection: close\r$/m);
    assert.ok(answer.endsWith(JSON.stringify({ message })), answer);
  }
});

test("a body of exactly the limit is read", async () => {
  const body = JSON.stringify({ a: "x".repeat(MAX_BODY_BYTES - 8) });
  assert.equal(Buffer.byteLength(body), MAX_BODY_BYTES);

  assert.equal((await post(body)).status, 200);
});

test("a device that can only read is rejected before its body is read", { timeout: 5_000 }, async () => {
  const answer = await sendRaw(url, "POST /read-only HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\n{");

  assert.match(answer, /^HTTP\/1\.1 403 /);
  assert.match(answer, /^Connection: close\r$/m);
});
