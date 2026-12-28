import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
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
import { PageAccess } from "#contexts/setup/application/page-access.js";
import { PairingService } from "#contexts/setup/application/pairing.service.js";
import { SetupController } from "#contexts/setup/application/setup.controller.js";
import { SetupService } from "#contexts/setup/application/setup.service.js";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";
import { GitHistoryClient } from "#contexts/repos/infrastructure/git-history.client.js";
import { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { GitWriteClient } from "#contexts/repos/infrastructure/git-write.client.js";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { pageRoutes } from "#routes/page.routes.js";
import { getApiAddress, getPortInUseMessage } from "#utils/api-address.js";
import { isLoopback } from "#utils/client-address.js";
import { type Config, getConfigPath, getStatePath, loadServerConfig, readConfigText, readPort } from "#utils/config.js";
import { updateDevices, watchConfig } from "#utils/config-watcher.js";
import { createApp } from "#utils/create-app.js";
import { createPageApp } from "#utils/create-page-app.js";
import { createServer } from "#utils/create-server.js";
import { startLanServer } from "#utils/lan-server.js";
import { getPcName } from "#utils/pair-setup.js";
import { PAGE_PORT, startPageServer } from "#utils/page-server.js";

const { host, port } = getApiAddress();
const pagePort = readPort("GITAWAY_PAGE_PORT", PAGE_PORT);
if (port === pagePort) {
  throw new Error(`GITAWAY_PORT and GITAWAY_PAGE_PORT can't both be ${port}`);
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
let lanProblems: string[] = [];
// The text of the file whose config is applied, which the page shows
let appliedText = configText;

function openLan(): void {
  // With the array of the authenticator: a connection only works if both find the same device
  lanProblems = [];
  stopLan = lan && startLanServer(server, {
    lan, devices: config.devices, dependencies, onProblem: (problems) => (lanProblems = problems),
  });
}

function applyConfig(next: Config, text: string): void {
  appliedText = text;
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

// The local page, with its own app and its own port
async function openPage(checkConfig: () => void): Promise<void> {
  const access = new PageAccess();
  const setupService = new SetupService({
    configPath,
    pcName: getPcName(hostname()),
    checkConfig,
    getApplied: () => ({ config: { roots, devices: config.devices, ...(lan && { lan }) }, text: appliedText }),
    getLanProblems: () => lanProblems,
    locationRepository,
    commitRepository,
  });
  const pairingService = new PairingService({ setup: setupService, pcName: getPcName(hostname()) });
  server.on("close", () => pairingService.close());
  const page = await startPageServer({
    port: pagePort,
    runtimeDir: process.env.XDG_RUNTIME_DIR,
    access,
    app: createPageApp(express(), {
      // From src/utils and from dist/utils
      folder: fileURLToPath(new URL("../dist/page/", import.meta.url)),
      routes: pageRoutes(access, new SetupController(setupService, pairingService)),
    }),
  });
  if (page) {
    server.on("close", page.stop);
  }
}

const server = createServer(app).listen(port, host, () => {
  console.log(`API listening on http://${host}:${port}`);
  openLan();
  const watcher = watchConfig(configPath, applyConfig, { text: configText });
  void openPage(watcher.check);
});
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") {
    throw error;
  }
  // Nothing else was started, so the process ends
  console.error(getPortInUseMessage(port));
  process.exitCode = 1;
});
