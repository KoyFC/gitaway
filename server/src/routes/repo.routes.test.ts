import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express, { type Request, type Response } from "express";
import type { HistoryController } from "#contexts/repos/application/history.controller.js";
import type { RepoController } from "#contexts/repos/application/repo.controller.js";
import type { RepoWriteController } from "#contexts/repos/application/repo-write.controller.js";
import { errorMiddleware } from "#middlewares/error.middleware.js";
import { repoRoutes } from "#routes/repo.routes.js";

const waiting: (() => void)[] = [];
const controller = {
  async findAll(_req: Request, res: Response) {
    await new Promise<void>((resolve) => waiting.push(resolve));
    res.json({});
  },
} as unknown as RepoController;

const server = express().use(repoRoutes(controller, {} as RepoWriteController, {} as HistoryController)).use(errorMiddleware).listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/repos`;
after(() => {
  server.close();
  server.closeAllConnections();
});

async function waitForHandlers(count: number): Promise<void> {
  while (waiting.length < count) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("only 4 requests use git at the same time, counting the abandoned ones", { timeout: 10_000 }, async () => {
  const abort = new AbortController();
  const abandoned = fetch(url, { signal: abort.signal }).catch(() => null);
  const active = [fetch(url), fetch(url), fetch(url)];
  await waitForHandlers(4);
  abort.abort();
  await abandoned;

  assert.equal((await fetch(url)).status, 503);

  waiting.splice(0).forEach((finish) => finish());
  assert.deepEqual((await Promise.all(active)).map((res) => res.status), [200, 200, 200]);

  const next = fetch(url);
  await waitForHandlers(1);
  waiting.splice(0).forEach((finish) => finish());
  assert.equal((await next).status, 200);
});
