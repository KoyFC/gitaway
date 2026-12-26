import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import express from "express";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { createApp } from "#utils/create-app.js";

const key = generateDeviceKey();
const authenticator = new DeviceAuthenticator([
  { name: "other", keyHash: hashDeviceKey(generateDeviceKey()) },
  { name: "3ds", keyHash: hashDeviceKey(key) },
]);
const server = createApp(express(), { authenticator }).listen(0, "127.0.0.1");
let baseUrl: string;

before(async () => {
  if (!server.listening) {
    await once(server, "listening");
  }
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(() => server.close());

test("GET /api/health returns ok without a key", async () => {
  const res = await fetch(`${baseUrl}/api/health`);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});

test("unknown routes return a JSON 404", async () => {
  const res = await fetch(`${baseUrl}/api/unknown`, { headers: { Authorization: `Bearer ${key}` } });

  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { message: "Route not found" });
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
