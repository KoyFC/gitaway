import { once } from "node:events";
import { type AddressInfo, connect } from "node:net";
import express from "express";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import { HistoryController } from "#contexts/repos/application/history.controller.js";
import { HistoryService } from "#contexts/repos/application/history.service.js";
import { RepoController } from "#contexts/repos/application/repo.controller.js";
import { RepoService } from "#contexts/repos/application/repo.service.js";
import { RepoWriteController } from "#contexts/repos/application/repo-write.controller.js";
import { RepoWriteService } from "#contexts/repos/application/repo-write.service.js";
import { WriteQueue } from "#contexts/repos/application/write.queue.js";
import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";
import { GitHistoryClient } from "#contexts/repos/infrastructure/git-history.client.js";
import { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { GitWriteClient } from "#contexts/repos/infrastructure/git-write.client.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { createApp } from "#utils/create-app.js";
import { createServer } from "#utils/create-server.js";

export type TestResponse = { status: number; body: any };

// Sends exactly these bytes, which can be less than what the headers announce,
// and returns everything received until the server closes the connection
export function sendRaw(url: string, request: string): Promise<string> {
  return new Promise((resolve) => {
    let answer = "";
    const socket = connect(Number(new URL(url).port), "127.0.0.1", () => socket.write(request));
    socket.setEncoding("utf8").on("data", (text: string) => (answer += text));
    // The server can reset it, as there are bytes that it never read
    socket.on("error", () => {});
    socket.on("close", () => resolve(answer));
  });
}

// The whole API on a free port, with one device
export async function startTestServer(roots: string[], gitRunner = new GitRunner(), { write = false, onCommit, devices }: {
  write?: boolean | string[];
  onCommit?: (commit: DeviceCommit) => void;
  // Instead of its own, so that a test can change them as the server does
  devices?: Device[];
} = {}) {
  const key = generateDeviceKey();
  // Returned, so that a test can change what it can do
  const device: Device = { name: "3ds", keyHash: hashDeviceKey(key), ...(write && { write }) };
  const authenticator = new DeviceAuthenticator(devices ?? [
    { name: "other", keyHash: hashDeviceKey(generateDeviceKey()) },
    device,
  ]);
  const gitClient = new GitClient(gitRunner);
  const writeQueue = new WriteQueue();
  const repoService = new RepoService(new RepoLocationFilesystemRepository(roots), gitClient, writeQueue);
  const repoController = new RepoController(repoService);
  const writeClient = new GitWriteClient(gitRunner, gitClient);
  const repoWriteService = new RepoWriteService(repoService, gitClient, writeClient, writeQueue, onCommit);
  const repoWriteController = new RepoWriteController(repoWriteService);

  const historyController = new HistoryController(new HistoryService(repoService, new GitHistoryClient(gitRunner)));

  const dependencies = { authenticator, repoController, repoWriteController, historyController };
  const app = createApp(express(), dependencies);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function get(path: string, query: Record<string, string> = {}): Promise<TestResponse> {
    const res = await fetch(`${baseUrl}${path}?${new URLSearchParams(query)}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    return { status: res.status, body: await res.json() };
  }

  async function post(path: string, body: unknown): Promise<TestResponse> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  function close(): void {
    server.close();
    server.closeAllConnections();
  }

  return { baseUrl, key, device, get, post, close, dependencies, gitClient, repoService, repoWriteService, writeQueue, writeClient };
}
