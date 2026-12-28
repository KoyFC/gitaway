import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import express from "express";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { PageAccess } from "#contexts/setup/application/page-access.js";
import { PairingService, type PairingServiceOptions } from "#contexts/setup/application/pairing.service.js";
import { SetupController } from "#contexts/setup/application/setup.controller.js";
import { SetupService, type SetupOptions } from "#contexts/setup/application/setup.service.js";
import { pageRoutes } from "#routes/page.routes.js";
import { loadServerConfig, readConfigText } from "#utils/config.js";
import { updateDevices, watchConfig } from "#utils/config-watcher.js";
import { createPageApp } from "#utils/create-page-app.js";

// The local page with the services behind it, for the tests of what it changes

const card = (address: string): NetworkInterfaceInfo[] => [{
  address, netmask: "255.255.255.0", family: "IPv4", internal: false, mac: "00:00:00:00:00:00", cidr: null,
}];
// Made up: test0 and test1 have a private address
export const INTERFACES = { test0: card("192.168.1.20"), test1: card("10.0.0.5") };

let count = 0;

// A page whose server applies the config file as index.ts does, with everything in a
// temporary folder. null is without a config file.
export async function startSetupPage(
  t: TestContext,
  folder: string,
  config: object | null,
  options: Partial<SetupOptions> = {},
  pairing: PairingServiceOptions["pairing"] = {},
) {
  const name = `config-${++count}`;
  const configPath = join(folder, `${name}.json`);
  if (config !== null) {
    writeFileSync(configPath, JSON.stringify(config));
  }
  let text = readConfigText(configPath);
  let applied = loadServerConfig(configPath, text);
  const { devices } = applied;
  const locationRepository = new RepoLocationFilesystemRepository(applied.roots);
  // Its interval never comes, so only what the service asks for is applied
  const watcher = watchConfig(configPath, (next, nextText) => {
    updateDevices(devices, next.devices);
    applied = { ...next, devices };
    text = nextText;
    locationRepository.setRoots(next.roots);
  }, { text, intervalMs: 3_600_000, log: () => {} });
  t.after(watcher.stop);

  const service = new SetupService({
    configPath,
    pcName: "My PC",
    getApplied: () => ({ config: applied, text }),
    checkConfig: watcher.check,
    getLanProblems: () => [],
    locationRepository,
    commitRepository: new DeviceCommitFileRepository(join(folder, `${name}.jsonl`)),
    getInterfaces: () => INTERFACES,
    isPhysical: () => true,
    findFirewall: () => "ufw",
    folderDialog: { isAvailable: () => true, choose: async () => ({ status: "done", path: folder }) },
    ...options,
  });
  const pairingService = new PairingService({
    setup: service, pcName: "My PC", getInterfaces: () => INTERFACES, pairing,
  });
  t.after(() => pairingService.close());

  // The files of the page, which these tests don't look at
  const pageFolder = join(folder, "page");
  mkdirSync(pageFolder, { recursive: true });
  for (const file of ["index.html", "style.css", "main.js"]) {
    writeFileSync(join(pageFolder, file), "");
  }
  const access = new PageAccess();
  const app = createPageApp(express(), {
    folder: pageFolder, routes: pageRoutes(access, new SetupController(service, pairingService)),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const token = access.openSession(access.createCode())!;
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/page/api`;
  // Everything that the page was told, to check what is never in it
  let received = "";

  async function request(path: string, init: RequestInit): Promise<{ status: number; body: any }> {
    const res = await fetch(`${baseUrl}/${path}`, init);
    const answer = await res.text();
    received += answer;
    return { status: res.status, body: JSON.parse(answer) };
  }
  const headers = { Authorization: `Bearer ${token}` };
  const post = (path: string, body: unknown, signal?: AbortSignal) => request(path, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Origin: new URL(baseUrl).origin },
    body: JSON.stringify(body),
    ...(signal && { signal }),
  });
  const state = async () => (await request("state", { headers })).body;
  // With the revision of what the page shows now
  const change = async (path: string, body: object) => post(path, { revision: (await state()).revision, ...body });
  const file = () => JSON.parse(readFileSync(configPath, "utf8"));

  return { post, state, change, file, configPath, devices, baseUrl, pairingService, received: () => received };
}
