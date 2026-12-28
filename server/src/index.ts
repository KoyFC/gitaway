import { isDeepStrictEqual } from "node:util";
import express from "express";
import { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { HistoryController } from "#contexts/repos/application/history.controller.js";
import { HistoryService } from "#contexts/repos/application/history.service.js";
import { RepoController } from "#contexts/repos/application/repo.controller.js";
import { RepoService } from "#contexts/repos/application/repo.service.js";
import { RepoWriteController } from "#contexts/repos/application/repo-write.controller.js";
import { RepoWriteService } from "#contexts/repos/application/repo-write.service.js";
import { WriteQueue } from "#contexts/repos/application/write.queue.js";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";
import { GitHistoryClient } from "#contexts/repos/infrastructure/git-history.client.js";
import { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { GitWriteClient } from "#contexts/repos/infrastructure/git-write.client.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { isLoopback } from "#utils/client-address.js";
import { type Config, getConfigPath, getStatePath, loadServerConfig, readConfigText } from "#utils/config.js";
import { updateDevices, watchConfig } from "#utils/config-watcher.js";
import { createApp } from "#utils/create-app.js";
import { createServer } from "#utils/create-server.js";
import { startLanServer } from "#utils/lan-server.js";

const host = process.env.GITAWAY_HOST ?? "127.0.0.1";
const port = Number(process.env.GITAWAY_PORT ?? 8420);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("GITAWAY_PORT must be an integer from 1 to 65535");
}

const configPath = getConfigPath();
// Read only once, so that a change made while starting is still seen as one
const configText = readConfigText(configPath);
const config = loadServerConfig(configPath, configText);
if (config.devices.length === 0) {
  console.warn("No devices yet, so only /api/health will answer. Add one with: npm run pair");
}
if (config.roots.length === 0) {
  console.warn(`No folders yet, so there are no repos. Run npm run pair, or add them to roots in ${configPath}`);
}

const app = express();

const authenticator = new DeviceAuthenticator(config.devices);

const locationRepository = new RepoLocationFilesystemRepository(config.roots);
const gitRunner = new GitRunner();
const gitClient = new GitClient(gitRunner);
// Shared, so that a status waits for the changes to its repo
const writeQueue = new WriteQueue();
const repoService = new RepoService(locationRepository, gitClient, writeQueue);
const repoController = new RepoController(repoService);
const writeClient = new GitWriteClient(gitRunner, gitClient);
const commitRepository = new DeviceCommitFileRepository(getStatePath());
const repoWriteService = new RepoWriteService(
  repoService, gitClient, writeClient, writeQueue, (commit) => commitRepository.add(commit),
);
const repoWriteController = new RepoWriteController(repoWriteService);

const historyController = new HistoryController(new HistoryService(repoService, new GitHistoryClient(gitRunner)));

const dependencies = { authenticator, repoController, repoWriteController, historyController };
createApp(app, dependencies);

if (!isLoopback(host)) {
  console.warn(`Without HTTPS, anyone in the network of ${host} could read the key and your code`);
}

let { lan, roots } = config;
let stopLan: (() => void) | undefined;

function openLan(): void {
  // With the array of the authenticator: a connection only works if both find the same device
  stopLan = lan && startLanServer(server, { lan, devices: config.devices, dependencies });
}

function applyConfig(next: Config): void {
  updateDevices(config.devices, next.devices);
  if (!isDeepStrictEqual(next.lan, lan)) {
    stopLan?.();
    lan = next.lan;
    openLan();
  }
  // Only when they change, as it forgets the repos already found
  if (!isDeepStrictEqual(next.roots, roots)) {
    roots = next.roots;
    locationRepository.setRoots(roots);
  }
}

// If listening fails, the error is thrown because nothing handles it
const server = createServer(app).listen(port, host, () => {
  console.log(`API listening on http://${host}:${port}`);
  openLan();
  watchConfig(configPath, applyConfig, { text: configText });
});
