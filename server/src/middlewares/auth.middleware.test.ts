import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { requireWrite } from "#middlewares/auth.middleware.js";
import { errorMiddleware } from "#middlewares/error.middleware.js";

test("only a device with write gets past requireWrite", async (t) => {
  let device = {};
  const app = express().use((_req, res, next) => {
    res.locals.device = device;
    next();
  });
  app.get("/", requireWrite, (_req, res) => {
    res.json({});
  });
  const server = app.use(errorMiddleware).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  for (const readOnly of [{}, { write: false }]) {
    device = readOnly;
    const res = await fetch(url);

    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), {
      message: "This device can only read. The README explains how to let it write",
      code: "read-only",
    });
  }

  device = { write: true };
  assert.equal((await fetch(url)).status, 200);
});
