import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  accessSync, chmodSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseConfig, readConfigText } from "#utils/config.js";
import { NotRunningError, openPage } from "#utils/page-link.js";
import { PAGE_PORT } from "#utils/page-server.js";
import { getDesktopEntry, getLauncher, getUnit, MARKER, readUnitVariable } from "#utils/service-files.js";

// Installs gitaway as a service of the user of systemd, removes it and opens its page. Everything that
// reaches outside can be replaced, so that the tests touch nothing of the PC.

const SERVICE = "gitaway";
// Inside each folder of the app, to know that it is ours
const FOLDER_MARKER = ".created-by-gitaway";
const MIN_NODE = 24;
const API_PORT = 8420;
const COMMAND_TIMEOUT_MS = 30_000;
// Stopping waits for the commits, up to the TimeoutStopSec of the unit
const STOP_TIMEOUT_MS = 90_000;
const HEALTH_TIMEOUT_MS = 15_000;
// A server that ends right after starting is started again, so once is not enough
const HEALTH_HOLD_MS = 3_000;
const HEALTH_INTERVAL_MS = 500;
const START_TIMEOUT_MS = 10_000;
const START_INTERVAL_MS = 250;
// The variables of the user that the service needs to find the same files and keys
const COPIED_VARIABLES = ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "GNUPGHOME"];
const SEE_LOG = `See why with: journalctl --user -u ${SERVICE}`;

export type RunOptions = {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  // 0 is without a limit
  timeoutMs?: number;
  // What it prints is shown
  show?: boolean;
};

// code is null if it could not run or did not end by itself
export type RunResult = { code: number | null; stdout: string };

export type Runner = (command: string, args: string[], options: RunOptions) => Promise<RunResult>;

export type Clock = { now: () => number; sleep: (ms: number) => Promise<unknown> };

export type ServiceOptions = {
  env?: NodeJS.ProcessEnv;
  run?: Runner;
  log?: (message: string) => void;
  uid?: number;
};

export type InstallOptions = ServiceOptions & {
  // The server folder of the repo, already built
  source: string;
  nodePath?: string;
  nodeVersion?: string;
  // Where the installed server listens
  port?: number;
  fetch?: typeof fetch;
  clock?: Clock;
};

export type UninstallOptions = ServiceOptions & {
  // Asks a yes or no question. Without it, nothing can be asked and the data is kept.
  confirm?: (question: string) => Promise<boolean>;
};

export type OpenCommandOptions = ServiceOptions & {
  // Whether there is a terminal where errors can be read
  isTty: boolean;
  pagePort?: number;
  clock?: Clock;
};

const realClock: Clock = { now: () => performance.now(), sleep: (ms) => delay(ms) };

export const runCommand: Runner = (command, args, { env, cwd, timeoutMs = COMMAND_TIMEOUT_MS, show = false }) => {
  return new Promise((resolve) => {
    let stdout = "";
    const child = spawn(command, args, {
      env,
      cwd,
      stdio: show ? "inherit" : ["ignore", "pipe", "ignore"],
      timeout: timeoutMs,
    });
    child.stdout?.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.on("error", () => resolve({ code: null, stdout }));
    child.on("close", (code) => resolve({ code, stdout }));
  });
};

export function getServicePaths(env: NodeJS.ProcessEnv) {
  const home = env.HOME || homedir();
  // Only absolute ones count, as the specification of XDG says
  const folder = (value: string | undefined, fallback: string) => (value && isAbsolute(value) ? value : join(home, fallback));
  const config = folder(env.XDG_CONFIG_HOME, ".config");
  const data = folder(env.XDG_DATA_HOME, ".local/share");
  const dataFolder = join(data, "gitaway");

  return {
    home,
    dataFolder,
    app: join(dataFolder, "app"),
    appNew: join(dataFolder, "app.new"),
    appOld: join(dataFolder, "app.old"),
    unit: join(config, "systemd", "user", `${SERVICE}.service`),
    bin: join(home, ".local", "bin"),
    launcher: join(home, ".local", "bin", "gitaway"),
    desktop: join(data, "applications", "gitaway.desktop"),
    // As the server finds it without GITAWAY_CONFIG, which the service does not get
    configFile: join(home, ".config", "gitaway", "config.json"),
    stateHome: folder(env.XDG_STATE_HOME, ".local/state"),
  };
}

type ServicePaths = ReturnType<typeof getServicePaths>;

export async function install(options: InstallOptions): Promise<void> {
  const {
    env = process.env, run = runCommand, log = console.log, source, port = API_PORT, clock = realClock,
    nodePath = process.execPath, nodeVersion = process.versions.node,
  } = options;
  const paths = getServicePaths(env);
  const systemctl = createSystemctl(run, env);

  checkNotRoot(options.uid);
  if (Number(nodeVersion.split(".")[0]) < MIN_NODE) {
    throw new Error(`gitaway needs Node ${MIN_NODE} or later, and this is ${nodeVersion}`);
  }
  await checkSystemd(systemctl);
  if (!existsSync(join(source, "dist", "index.js")) || !existsSync(join(source, "dist", "page", "main.js"))) {
    throw new Error("The server is not built. Run: npm run service:install");
  }
  // Every destination, before anything is changed
  checkDestinations(paths);
  checkConfigFile(paths.configFile);
  const files = getFiles(paths, env, nodePath);
  warnAbout(env, nodePath, log);
  const isActive = async () => (await systemctl(["is-active", SERVICE])).stdout.trim() === "active";
  if (!(await isActive()) && await isPortInUse(port)) {
    throw new Error(`Port ${port} is in use. If "npm run dev" or "npm start" is running, stop it first`);
  }

  // Left by an install that was cut: without an app, it was between moving the old one and the new one
  if (existsSync(paths.appOld) && !existsSync(paths.app)) {
    log("The last install was cut. Putting back the version that there was");
    renameSync(paths.appOld, paths.app);
  }
  rmSync(paths.appOld, { recursive: true, force: true });
  rmSync(paths.appNew, { recursive: true, force: true });

  const previous = [paths.unit, paths.launcher, paths.desktop].map(readPrevious);
  const hadService = previous[0]!.content !== null;
  const wasEnabled = hadService && (await systemctl(["is-enabled", SERVICE])).code === 0;
  // The folders that did not exist, to remove them if the first install fails
  const created = [paths.dataFolder, ...files.map(({ path }) => dirname(path))].flatMap(findMissingFolders);

  try {
    await prepareApp(paths, source, run, env, log);
  } catch (error) {
    rmSync(paths.appNew, { recursive: true, force: true });
    removeEmpty(created);
    throw error;
  }

  const hadApp = existsSync(paths.app);
  let isSwapped = false;
  try {
    if (hadService) {
      await mustRun(systemctl, ["stop", SERVICE], STOP_TIMEOUT_MS);
    }
    if (hadApp) {
      renameSync(paths.app, paths.appOld);
    }
    renameSync(paths.appNew, paths.app);
    isSwapped = true;
    for (const { path, content, mode } of files) {
      writeFile(path, content, mode);
    }
    await mustRun(systemctl, ["daemon-reload"]);
    await mustRun(systemctl, ["enable", SERVICE]);
    await mustRun(systemctl, ["restart", SERVICE], STOP_TIMEOUT_MS);
    if (!(await waitHealthy(isActive, port, options.fetch ?? fetch, clock))) {
      throw new Error("The new server did not stay running");
    }
  } catch (error) {
    log(`${(error as Error).message}. Going back`);
    await systemctl(["stop", SERVICE], STOP_TIMEOUT_MS);
    // While its unit is there
    if (!wasEnabled) {
      await systemctl(["disable", SERVICE]);
    }
    if (isSwapped) {
      rmSync(paths.app, { recursive: true, force: true });
    }
    if (existsSync(paths.appOld)) {
      renameSync(paths.appOld, paths.app);
    }
    rmSync(paths.appNew, { recursive: true, force: true });
    for (const { path, content, mode } of previous) {
      if (content === null) {
        rmSync(path, { force: true });
      } else {
        writeFile(path, content, mode);
      }
    }
    await systemctl(["daemon-reload"]);
    if (hadService) {
      await systemctl(["restart", SERVICE], STOP_TIMEOUT_MS);
    }
    removeEmpty(created);
    throw new Error(`Not installed: ${hadService ? "the previous version is back" : "everything was removed"}. ${SEE_LOG}`);
  }
  rmSync(paths.appOld, { recursive: true, force: true });

  log("gitaway is installed and running. It starts when you log in");
  const isInPath = (env.PATH ?? "").split(delimiter).includes(paths.bin);
  log(`Open its page from the menu of applications, or with: ${isInPath ? "gitaway" : paths.launcher}`);
  if (!isInPath) {
    log(`${paths.bin} is not in your PATH: add it to run "gitaway" by its name`);
  }
}

export async function uninstall(options: UninstallOptions = {}): Promise<void> {
  const { env = process.env, run = runCommand, log = console.log, confirm } = options;
  const paths = getServicePaths(env);
  const systemctl = createSystemctl(run, env);

  checkNotRoot(options.uid);
  await checkSystemd(systemctl);
  checkDestinations(paths);

  // Where the service kept the history, which can be other than the one of this terminal
  let stateHome = paths.stateHome;
  if (existsSync(paths.unit)) {
    // Without it in the unit, the service used the usual one, whatever this terminal says
    stateHome = readUnitVariable(readFileSync(paths.unit, "utf8"), "XDG_STATE_HOME") ?? join(paths.home, ".local", "state");
    const { code } = await systemctl(["disable", "--now", SERVICE], STOP_TIMEOUT_MS);
    if (code !== 0) {
      throw new Error(`Can't stop the service, so nothing was removed. ${SEE_LOG}`);
    }
  }
  for (const path of [paths.unit, paths.launcher, paths.desktop, paths.app, paths.appNew, paths.appOld]) {
    rmSync(path, { recursive: true, force: true });
  }
  removeEmpty([paths.dataFolder]);
  await systemctl(["daemon-reload"]);
  log("gitaway is removed");

  const data = [paths.configFile, join(stateHome, "gitaway", "commits.jsonl")]
    .filter((path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined);
  if (data.length === 0) {
    return;
  }
  const isDeleted = confirm !== undefined && await confirm(
    "Delete also your config and the history of commits? Your devices would have to be paired again",
  );
  if (!isDeleted) {
    log(`Kept, so your devices work again if you install it again:\n  ${data.join("\n  ")}`);
    return;
  }
  // A link is removed, not what it points to
  data.forEach((path) => rmSync(path, { force: true }));
  removeEmpty(data.map((path) => dirname(path)));
  log("Deleted. Your devices have to be paired again");
}

// The command "gitaway": opens the page, starting the service if it is not running. Returns the exit code.
export async function openFromCommand(options: OpenCommandOptions): Promise<number> {
  const {
    env = process.env, run = runCommand, log = console.log, isTty, pagePort = PAGE_PORT, clock = realClock,
  } = options;
  let last = "";
  const open = () => openPage({
    runtimeDir: env.XDG_RUNTIME_DIR,
    port: pagePort,
    isTty,
    log: (message) => {
      last = message;
      log(message);
    },
  });

  try {
    let isOpened;
    try {
      isOpened = await open();
    } catch (error) {
      if (!(error instanceof NotRunningError)) {
        throw error;
      }
      isOpened = await startAndOpen(createSystemctl(run, env), open, clock);
    }
    if (!isOpened) {
      throw new Error(last);
    }
    return 0;
  } catch (error) {
    const { message } = error as Error;
    console.error(message);
    // From the menu nothing of this is seen
    if (!isTty) {
      await run("notify-send", ["gitaway", message], { env });
    }
    return 1;
  }
}

async function startAndOpen(systemctl: Systemctl, open: () => Promise<boolean>, clock: Clock): Promise<boolean> {
  const failed = new Error(`gitaway could not be started. ${SEE_LOG}`);
  if ((await systemctl(["start", SERVICE])).code !== 0) {
    throw failed;
  }
  const deadline = clock.now() + START_TIMEOUT_MS;
  // Asking for the link, as a socket that was left says nothing
  while (clock.now() < deadline) {
    try {
      return await open();
    } catch (error) {
      if (!(error instanceof NotRunningError)) {
        throw error;
      }
    }
    await clock.sleep(START_INTERVAL_MS);
  }
  throw failed;
}

type Systemctl = (args: string[], timeoutMs?: number) => Promise<RunResult>;

function createSystemctl(run: Runner, env: NodeJS.ProcessEnv): Systemctl {
  return (args, timeoutMs) => run("systemctl", ["--user", ...args], { env, ...(timeoutMs && { timeoutMs }) });
}

async function mustRun(systemctl: Systemctl, args: string[], timeoutMs?: number): Promise<void> {
  if ((await systemctl(args, timeoutMs)).code !== 0) {
    throw new Error(`"systemctl --user ${args.join(" ")}" failed`);
  }
}

function checkNotRoot(uid = process.getuid!()): void {
  if (uid === 0) {
    throw new Error("Don't run this as root or with sudo: gitaway is a service of your user");
  }
}

async function checkSystemd(systemctl: Systemctl): Promise<void> {
  // is-system-running also fails when some other service did
  if ((await systemctl(["show-environment"])).code !== 0) {
    throw new Error("This needs systemd for your user, and \"systemctl --user\" does not work here");
  }
}

// Nothing that is not ours is replaced or removed, and links are not followed
function checkDestinations(paths: ServicePaths): void {
  const refuse = (path: string) => new Error(`${path} was not created by gitaway. Move it away and try again`);
  const getStats = (path: string) => lstatSync(path, { throwIfNoEntry: false });
  const isOurFile = (path: string) => getStats(path)?.isFile() === true
    && readFileSync(path, "utf8").split("\n").includes(`# ${MARKER}`);

  for (const path of [paths.unit, paths.launcher, paths.desktop]) {
    if (getStats(path) !== undefined && !isOurFile(path)) {
      throw refuse(path);
    }
  }
  const dataStats = getStats(paths.dataFolder);
  if (dataStats !== undefined && !dataStats.isDirectory()) {
    throw refuse(paths.dataFolder);
  }
  for (const path of [paths.app, paths.appNew, paths.appOld]) {
    const stats = getStats(path);
    if (stats !== undefined && !(stats.isDirectory() && isOurFile(join(path, FOLDER_MARKER)))) {
      throw refuse(path);
    }
  }
}

// A server with a file that is not valid ends at start, so it is checked before stopping the old one
function checkConfigFile(path: string): void {
  let text: string | null;
  try {
    text = readConfigText(path);
  } catch {
    throw new Error(`${path} can't be read. Fix it before installing`);
  }
  if (text === null) {
    return;
  }
  try {
    parseConfig(text);
  } catch (error) {
    // Its messages have nothing of the file
    throw new Error(`${(error as Error).message}. Fix ${path} before installing`);
  }
}

function getFiles(paths: ServicePaths, env: NodeJS.ProcessEnv, node: string) {
  const git = findGit(env);
  const unit = getUnit({
    node,
    script: join(paths.app, "dist", "index.js"),
    path: [...new Set([dirname(node), dirname(git), "/usr/local/bin", "/usr/bin", "/bin"])],
    env: Object.fromEntries(COPIED_VARIABLES.flatMap((name) => (env[name] ? [[name, env[name]]] : []))),
  });

  return [
    { path: paths.unit, content: unit, mode: 0o644 },
    { path: paths.launcher, content: getLauncher(node, join(paths.app, "dist", "utils", "cli.js")), mode: 0o755 },
    { path: paths.desktop, content: getDesktopEntry(paths.launcher), mode: 0o644 },
  ];
}

function findGit(env: NodeJS.ProcessEnv): string {
  // npm adds the folders of node_modules, which the service must not use
  const folders = (env.PATH ?? "").split(delimiter)
    .filter((folder) => isAbsolute(folder) && !folder.split("/").includes("node_modules"));
  const git = folders.map((folder) => join(folder, "git")).find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
  if (git === undefined) {
    throw new Error("git is not in your PATH");
  }
  return git;
}

function warnAbout(env: NodeJS.ProcessEnv, node: string, log: (message: string) => void): void {
  const ignored = Object.keys(env).filter((name) => name.startsWith("GITAWAY_"));
  if (ignored.length > 0) {
    log(`Warning: the service does not use ${ignored.join(", ")} of this terminal`);
  }
  if (/\/(\.nvm|\.?fnm)\//.test(node)) {
    log(`Warning: the service uses ${node}. If you remove that version of Node, install gitaway again`);
  }
}

// The app is built beside the one that runs, which goes on meanwhile
async function prepareApp(
  paths: ServicePaths,
  source: string,
  run: Runner,
  env: NodeJS.ProcessEnv,
  log: (message: string) => void,
): Promise<void> {
  log(`Copying gitaway to ${paths.app}`);
  mkdirSync(paths.dataFolder, { recursive: true });
  // Renamed once it has its marker, so that app.new is always known to be ours
  const folder = mkdtempSync(join(paths.dataFolder, "app.tmp-"));
  writeFileSync(join(folder, FOLDER_MARKER), `# ${MARKER}\n`);
  renameSync(folder, paths.appNew);
  cpSync(join(source, "dist"), join(paths.appNew, "dist"), {
    recursive: true,
    // Without the tests and their helpers
    filter: (file) => !file.endsWith(".test.js") && !/^test-.*\.js$/.test(basename(file)),
  });
  for (const file of ["package.json", "package-lock.json"]) {
    cpSync(join(source, file), join(paths.appNew, file));
  }
  // Set by "npm run", and it would point to the repo
  const { npm_config_local_prefix: _, ...own } = env;
  const { code } = await run("npm", ["ci", "--omit=dev", "--ignore-scripts"], {
    env: own, cwd: paths.appNew, timeoutMs: 0, show: true,
  });
  if (code !== 0) {
    throw new Error("npm ci failed, so nothing was installed or changed");
  }
}

async function waitHealthy(
  isActive: () => Promise<boolean>,
  port: number,
  request: typeof fetch,
  clock: Clock,
): Promise<boolean> {
  // Both, as another server could answer on the port, and ours could be active and not listening
  async function isHealthy(): Promise<boolean> {
    if (!(await isActive())) {
      return false;
    }
    try {
      const res = await request(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2_000) });
      return res.ok && ((await res.json()) as { status?: unknown }).status === "ok";
    } catch {
      return false;
    }
  }
  const deadline = clock.now() + HEALTH_TIMEOUT_MS;
  while (clock.now() < deadline) {
    if (await isHealthy()) {
      await clock.sleep(HEALTH_HOLD_MS);
      return isHealthy();
    }
    await clock.sleep(HEALTH_INTERVAL_MS);
  }
  return false;
}

async function isPortInUse(port: number): Promise<boolean> {
  const server = createServer();
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    server.close();
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
      throw error;
    }
    return true;
  }
}

// What a destination had, to put it back
function readPrevious(path: string): { path: string; content: string | null; mode: number } {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  return { path, content: stats ? readFileSync(path, "utf8") : null, mode: stats ? stats.mode & 0o777 : 0 };
}

function writeFile(path: string, content: string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  // Removed and created again, so that a link left there is not followed
  rmSync(temporary, { force: true });
  writeFileSync(temporary, content, { flag: "wx" });
  // Whatever the umask is
  chmodSync(temporary, mode);
  renameSync(temporary, path);
}

// The folders of a path that do not exist, the deepest first
function findMissingFolders(path: string): string[] {
  return existsSync(path) ? [] : [path, ...findMissingFolders(dirname(path))];
}

// Only the empty ones, the deepest first
function removeEmpty(folders: string[]): void {
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    try {
      if (readdirSync(folder).length === 0) {
        rmdirSync(folder);
      }
    } catch {
      // Already removed, or a link
    }
  }
}
