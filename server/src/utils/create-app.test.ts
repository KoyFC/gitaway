import assert from "node:assert/strict";
import { once } from "node:events";
import { get as httpGet, type IncomingMessage } from "node:http";
import { after, test } from "node:test";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { sendRaw, startTestServer } from "#utils/test-server.js";

const { baseUrl, key, get, close } = await startTestServer([]);
after(() => close());

test("GET /api/health returns ok without a key", async () => {
  const res = await fetch(`${baseUrl}/api/health`);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});

test("unknown routes return a JSON 404", async () => {
  assert.deepEqual(await get("/api/unknown"), { status: 404, body: { message: "Route not found" } });
});

test("everything but health needs a key, unknown routes included", async () => {
  for (const path of ["/api/repos", "/api/status", "/api/diff", "/api/unknown", "/"]) {
    const res = await fetch(`${baseUrl}${path}`);

    assert.equal(res.status, 401, path);
    assert.deepEqual(await res.json(), { message: "Authorization header must be: Bearer <key>" });
  }
});

test("wrong keys are rejected, and so are keys in the URL", async () => {
  for (const wrongKey of ["wrong", `${key}x`, key.slice(1), hashDeviceKey(key)]) {
    const res = await fetch(`${baseUrl}/api/repos`, { headers: { Authorization: `Bearer ${wrongKey}` } });

    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { message: "Invalid device key" });
  }

  assert.equal((await fetch(`${baseUrl}/api/repos?key=${key}`)).status, 401);
});

test("too many wrong keys get a 429, but a valid key still works", async (t) => {
  // With its own server, because every test connects from the same address
  const { baseUrl, key, close } = await startTestServer([]);
  t.after(() => close());
  const headers = { Authorization: "Bearer wrong" };
  for (let i = 0; i < 10; i++) {
    assert.equal((await fetch(`${baseUrl}/api/repos`, { headers })).status, 401);
  }

  const res = await fetch(`${baseUrl}/api/repos`, { headers });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);

  const valid = { ...headers, Authorization: `Bearer ${key}` };
  assert.equal((await fetch(`${baseUrl}/api/repos`, { headers: valid })).status, 200);
});

test("a body without a key is not read", { timeout: 5_000 }, async (t) => {
  // Its own server, so that the failures of the tests above don't add up to a 429
  const { baseUrl, close } = await startTestServer([]);
  t.after(() => close());
  const res = await fetch(`${baseUrl}/api/health`, { method: "POST", body: "x" });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("connection"), "close");

  // It announces much more than it sends, so waiting for the rest would never end
  const answer = await sendRaw(baseUrl, "POST /api/repos HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\nx");
  assert.match(answer, /^HTTP\/1\.1 401 /);
  assert.match(answer, /^Connection: close\r$/m);
});

test("the headers don't tell which framework it is, and too big ones are rejected", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.headers.get("x-powered-by"), null);

  assert.equal((await fetch(`${baseUrl}/api/health`, { headers: { "X-Big": "x".repeat(17_000) } })).status, 431);
});

test("the same content is not sent again to a client that has it", async (t) => {
  const { baseUrl, key, close } = await startTestServer([]);
  t.after(() => close());
  // Not with fetch, which adds "Cache-Control: no-cache" and always gets everything
  async function getRepos(headers: Record<string, string>) {
    const [res] = (await once(httpGet(`${baseUrl}/api/repos`, { headers }), "response")) as [IncomingMessage];
    const body = (await res.toArray()).join("");
    return { status: res.statusCode, etag: res.headers.etag ?? "", body };
  }
  const authorization = `Bearer ${key}`;
  const { etag } = await getRepos({ authorization });
  assert.notEqual(etag, "");

  assert.deepEqual(await getRepos({ authorization, "if-none-match": etag }), { status: 304, etag, body: "" });
  // Being told that nothing changed also needs a key
  assert.equal((await getRepos({ "if-none-match": etag })).status, 401);
});
