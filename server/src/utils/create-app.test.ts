import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import express from "express";
import { createApp } from "#utils/create-app.js";

const server = createApp(express()).listen(0, "127.0.0.1");
let baseUrl: string;

before(async () => {
  if (!server.listening) {
    await once(server, "listening");
  }
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(() => server.close());

test("GET /api/health returns ok", async () => {
  const res = await fetch(`${baseUrl}/api/health`);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});

test("unknown routes return a JSON 404", async () => {
  const res = await fetch(`${baseUrl}/api/unknown`);

  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { message: "Route not found" });
});
