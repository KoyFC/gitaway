import assert from "node:assert/strict";
import { after, test } from "node:test";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { startTestServer } from "#utils/test-server.js";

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
