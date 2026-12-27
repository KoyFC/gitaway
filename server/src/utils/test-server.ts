import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { RepoController } from "#contexts/repos/application/repo.controller.js";
import { RepoService } from "#contexts/repos/application/repo.service.js";
import { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { createApp } from "#utils/create-app.js";
import { createServer } from "#utils/create-server.js";

export type TestResponse = { status: number; body: any };

// The whole API on a free port, with one device
export async function startTestServer(roots: string[], gitRunner = new GitRunner(), { write = false } = {}) {
  const key = generateDeviceKey();
  const authenticator = new DeviceAuthenticator([
    { name: "other", keyHash: hashDeviceKey(generateDeviceKey()) },
    { name: "3ds", keyHash: hashDeviceKey(key), ...(write && { write }) },
  ]);
  const repoService = new RepoService(new RepoLocationFilesystemRepository(roots), new GitClient(gitRunner));
  const repoController = new RepoController(repoService);

  const server = createServer(createApp(express(), { authenticator, repoController })).listen(0, "127.0.0.1");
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

  return { baseUrl, key, get, post, close };
}
