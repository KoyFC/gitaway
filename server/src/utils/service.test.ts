import assert from "node:assert/strict";
import { once } from "node:events";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { PageAccess } from "#contexts/setup/application/page-access.js";
import { startPageServer } from "#utils/page-server.js";
import {
  getServicePaths, install, type InstallOptions, openFromCommand, type Runner, runCommand, uninstall,
} from "#utils/service.js";
import { getFreePort } from "#utils/test-pairing-client.js";
import { createTempDir } from "#utils/test-repo.js";

// The installer, with a systemctl and an npm that only write down what they are asked

const temp = createTempDir();
after(() => temp.remove());

// Keeps whether the service is enabled and active in a file
const SYSTEMCTL = `const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const [, ...args] = process.argv.slice(2);
const { FAKE_STATE: file, FAKE_LOG: log } = process.env;
appendFileSync(log, "systemctl " + args.join(" ") + "\\n");
const state = JSON.parse(readFileSync(file, "utf8"));
const [command] = args;
if (state.fail.includes(command)) {
  state.fail.splice(state.fail.indexOf(command), 1);
  writeFileSync(file, JSON.stringify(state));
  process.exit(1);
}
if (command === "is-active") {
  console.log(state.active ? "active" : "inactive");
  process.exit(state.active ? 0 : 3);
}
if (command === "is-enabled") process.exit(state.enabled ? 0 : 1);
if (command === "start" || command === "restart") state.active = true;
if (command === "stop") state.active = false;
if (command === "enable") state.enabled = true;
if (command === "disable") {
  state.enabled = false;
  if (args.includes("--now")) state.active = false;
}
writeFileSync(file, JSON.stringify(state));
`;

const NPM = `#!/bin/sh
echo "npm $* in $PWD" >> "$FAKE_LOG"
[ -z "$FAKE_NPM_FAILS" ] || exit 1
mkdir node_modules
`;

function write(path: string, content: string, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

let count = 0;

// A home with spaces in its path, a built server and the fake programs
async function setUp(t: TestContext) {
  const folder = join(temp.path, `case ${++count}`);
  const home = join(folder, "home of user");
  const bin = join(folder, "fake bin");
  const stateFile = join(folder, "systemctl.json");
  const logFile = join(folder, "commands.log");
  const source = join(folder, "repo", "server");
  write(join(bin, "systemctl.cjs"), SYSTEMCTL);
  write(join(bin, "systemctl"), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, "systemctl.cjs")}' "$@"\n`, 0o755);
  write(join(bin, "npm"), NPM, 0o755);
  // So that nothing of the PC is ever used, whatever a test does
  for (const program of ["journalctl", "notify-send", "xdg-open"]) {
    write(join(bin, program), `#!/bin/sh\necho "${program} $*" >> "$FAKE_LOG"\n`, 0o755);
  }
  write(stateFile, JSON.stringify({ active: false, enabled: false, fail: [] }));
  write(logFile, "");
  for (const file of ["index.js", "page/main.js", "utils/cli.js", "utils/config.test.js", "utils/test-repo.js"]) {
    write(join(source, "dist", file), "v1");
  }
  write(join(source, "package.json"), "{}");
  write(join(source, "package-lock.json"), "{}");

  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, "my config"),
    XDG_DATA_HOME: join(home, "my data"),
    XDG_STATE_HOME: join(home, "my state"),
    XDG_RUNTIME_DIR: join(folder, "run"),
    PATH: `${bin}:/usr/bin:/bin`,
    FAKE_STATE: stateFile,
    FAKE_LOG: logFile,
  };
  const paths = getServicePaths(env);
  const messages: string[] = [];
  const log = (message: string) => void messages.push(message);
  const port = await getFreePort();
  const readState = () => JSON.parse(readFileSync(stateFile, "utf8")) as { active: boolean; enabled: boolean };
  const setState = (state: object) => writeFileSync(stateFile, JSON.stringify({ ...readState(), ...state }));
  const commands = () => readFileSync(logFile, "utf8").trimEnd().split("\n");

  // The new server answers unless its code says that it is broken
  const request = (async () => {
    if (readFileSync(join(paths.app, "dist", "index.js"), "utf8") === "broken") {
      throw new Error("Connection refused");
    }
    return new Response(JSON.stringify({ status: "ok" }));
  }) as typeof fetch;
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => void (now += ms) };

  const run = (options: Partial<InstallOptions> = {}) =>
    install({ env, source, port, fetch: request, clock, log, uid: 1000, nodeVersion: "24.0.0", ...options });
  const remove = (confirm?: (question: string) => Promise<boolean>) =>
    uninstall({ env, log, uid: 1000, ...(confirm && { confirm }) });
  const setVersion = (version: string) => write(join(source, "dist", "index.js"), version);
  const version = () => readFileSync(join(paths.app, "dist", "index.js"), "utf8");
  const read = (path: string) => readFileSync(path, "utf8");
  // Everything under the home, with its contents
  function snapshot(at = home): string[] {
    if (!existsSync(at)) {
      return [];
    }
    return readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        return [`${path}/`, ...snapshot(path)];
      }
      return [`${path} ${entry.isSymbolicLink() ? "link" : readFileSync(path, "utf8")}`];
    }).sort();
  }

  return {
    folder, home, env, paths, source, port, clock, messages, readState, setState, commands, run, remove, setVersion,
    version, read, snapshot,
  };
}

test("it is installed with a clean copy, and started", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);

  await s.run();

  assert.equal(s.version(), "v1");
  assert.deepEqual(s.readState(), { active: true, enabled: true, fail: [] });
  const copied = readdirSync(join(s.paths.app, "dist"), { recursive: true }).map(String).sort();
  assert.deepEqual(copied, ["index.js", "page", "page/main.js", "utils", "utils/cli.js"]);
  assert.ok(existsSync(join(s.paths.app, "node_modules")) && existsSync(join(s.paths.app, "package-lock.json")));
  assert.deepEqual(readdirSync(s.paths.dataFolder), ["app"]);
  const unit = s.read(s.paths.unit);
  assert.match(unit, /^ExecStart=".*" ".*\/home of user\/my data\/gitaway\/app\/dist\/index\.js"$/m);
  assert.ok(unit.includes(`Environment="XDG_CONFIG_HOME=${s.env.XDG_CONFIG_HOME}"`));
  assert.ok(unit.includes(`Environment="XDG_STATE_HOME=${s.env.XDG_STATE_HOME}"`));
  // Only the folders of node and git, and the ones of the system
  const folders = [...new Set([dirname(process.execPath), "/usr/bin", "/usr/local/bin", "/bin"])];
  assert.ok(unit.includes(`Environment="PATH=${folders.join(":")}"`), unit);
  assert.equal(lstatSync(s.paths.launcher).mode & 0o777, 0o755);
  assert.ok(s.read(s.paths.desktop).includes(`Exec="${s.paths.launcher}"`));
  // The fakes were the ones used
  const commands = s.commands();
  assert.ok(commands.includes(`npm ci --omit=dev --ignore-scripts in ${s.paths.appNew}`), commands.join("\n"));
  assert.ok(commands.indexOf("systemctl daemon-reload") < commands.indexOf("systemctl restart gitaway"));
  assert.ok(s.messages.some((message) => message.includes("is not in your PATH")));
});

test("the service gets no GITAWAY_ variables, and it says so", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  s.env.GITAWAY_CONFIG = "/elsewhere/config.json";

  await s.run({ nodePath: "/home/x/.nvm/versions/node/v24.0.0/bin/node" });

  assert.doesNotMatch(s.read(s.paths.unit), /GITAWAY_CONFIG/);
  assert.ok(s.messages.some((message) => message.includes("GITAWAY_CONFIG")));
  assert.ok(s.messages.some((message) => message.includes("install gitaway again")));
});

test("installing again updates it", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  await s.run();
  s.setVersion("v2");

  await s.run();

  assert.equal(s.version(), "v2");
  assert.deepEqual(readdirSync(s.paths.dataFolder), ["app"]);
  assert.ok(s.commands().indexOf("systemctl stop gitaway") > s.commands().indexOf("systemctl restart gitaway"));
});

test("a first install that does not stay running leaves nothing", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  s.setVersion("broken");

  await assert.rejects(s.run(), /everything was removed.*journalctl --user -u gitaway/);

  assert.deepEqual(s.snapshot(), []);
  assert.deepEqual(s.readState(), { active: false, enabled: false, fail: [] });
  // Disabled while the unit was there
  assert.ok(s.commands().includes("systemctl disable gitaway"));
});

test("an update that does not stay running goes back, with its files", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  await s.run();
  for (const path of [s.paths.unit, s.paths.launcher, s.paths.desktop]) {
    writeFileSync(path, `${s.read(path)}# of the previous version\n`);
  }
  const before = s.snapshot();
  s.setVersion("broken");

  await assert.rejects(s.run(), /the previous version is back/);

  assert.equal(s.version(), "v1");
  assert.deepEqual(s.snapshot(), before);
  assert.deepEqual(s.readState(), { active: true, enabled: true, fail: [] });
  assert.equal(s.commands().at(-1), "systemctl restart gitaway");
});

test("an update that fails in systemctl goes back too", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  await s.run();
  const before = s.snapshot();
  s.setVersion("v2");
  s.setState({ fail: ["daemon-reload"] });

  await assert.rejects(s.run(), /the previous version is back/);

  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.readState().active, true);
});

test("a failed npm ci changes nothing", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  await s.run();
  const before = s.snapshot();
  s.setVersion("v2");
  s.env.FAKE_NPM_FAILS = "1";

  await assert.rejects(s.run(), /npm ci failed/);

  assert.deepEqual(s.snapshot(), before);
  assert.ok(!s.commands().includes("systemctl stop gitaway"));
});

test("an install that was cut is repaired", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  await s.run();
  // Between moving the old app and the new one
  renameSync(s.paths.app, s.paths.appOld);
  write(join(s.paths.appNew, ".created-by-gitaway"), "# Created by gitaway\n");
  s.setVersion("broken");

  await assert.rejects(s.run(), /the previous version is back/);

  assert.equal(s.version(), "v1");
  assert.deepEqual(readdirSync(s.paths.dataFolder), ["app"]);
});

test("what is not ours is not touched", { timeout: 30_000 }, async (t) => {
  const foreign: [string, (s: Awaited<ReturnType<typeof setUp>>) => void][] = [
    ["a file without the marker", (s) => write(s.paths.launcher, "#!/bin/sh\necho mine\n", 0o755)],
    ["a unit of another one", (s) => write(s.paths.unit, "[Service]\nExecStart=/bin/true\n")],
    ["a link", (s) => {
      const target = join(s.home, "target");
      write(target, "# Created by gitaway\n");
      mkdirSync(dirname(s.paths.desktop), { recursive: true });
      symlinkSync(target, s.paths.desktop);
    }],
    ["a folder without the marker", (s) => write(join(s.paths.app, "notes.txt"), "mine")],
    ["a folder left aside without the marker", (s) => write(join(s.paths.appOld, "notes.txt"), "mine")],
    ["a link to a folder", (s) => {
      write(join(s.home, "target", ".created-by-gitaway"), "# Created by gitaway\n");
      mkdirSync(s.paths.dataFolder, { recursive: true });
      symlinkSync(join(s.home, "target"), s.paths.appNew);
    }],
  ];
  for (const [name, create] of foreign) {
    const s = await setUp(t);
    create(s);
    const before = s.snapshot();

    await assert.rejects(s.run(), /was not created by gitaway/, name);
    await assert.rejects(s.remove(), /was not created by gitaway/, name);

    assert.deepEqual(s.snapshot(), before, name);
    assert.deepEqual(s.commands(), ["systemctl show-environment", "systemctl show-environment"], name);
  }
});

test("it is refused where it can't work", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);

  await assert.rejects(s.run({ uid: 0 }), /root/);
  await assert.rejects(s.run({ nodeVersion: "22.1.0" }), /Node 24/);
  s.setState({ fail: ["show-environment"] });
  await assert.rejects(s.run(), /systemd for your user/);

  const file = join(s.home, ".config", "gitaway", "config.json");
  write(file, `{ "secret": "do-not-print"`);
  await assert.rejects(s.run(), (error: Error) => /not valid JSON/.test(error.message) && !error.message.includes("do-not-print"));
  rmSync(file);

  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  await assert.rejects(s.run({ port: (server.address() as AddressInfo).port }), /is in use.*npm run dev/);

  assert.deepEqual(s.snapshot().filter((path) => path.includes("my ")), []);
});

test("uninstalling removes the program and keeps the data", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  const config = join(s.home, ".config", "gitaway", "config.json");
  const history = join(s.env.XDG_STATE_HOME!, "gitaway", "commits.jsonl");
  write(config, `{ "roots": [], "devices": [] }`);
  write(history, "");
  await s.run();
  s.messages.length = 0;
  // As from another terminal, without the variable that the service has
  const { XDG_STATE_HOME: _, ...env } = s.env;

  await uninstall({ env, uid: 1000, log: (message) => s.messages.push(message) });

  for (const path of [s.paths.unit, s.paths.launcher, s.paths.desktop, s.paths.dataFolder]) {
    assert.ok(!existsSync(path), path);
  }
  assert.ok(existsSync(config) && existsSync(history));
  assert.deepEqual(s.readState(), { active: false, enabled: false, fail: [] });
  assert.ok(s.messages.at(-1)!.includes(config) && s.messages.at(-1)!.includes(history), s.messages.join("\n"));
});

test("only the history that the service wrote is deleted", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  const { XDG_STATE_HOME: other, ...env } = s.env;
  const used = join(s.home, ".local", "state", "gitaway", "commits.jsonl");
  const unused = join(other!, "gitaway", "commits.jsonl");
  write(used, "");
  write(unused, "");
  // Installed without the variable, and removed from a terminal that has it
  await s.run({ env });

  await s.remove(async () => true);

  assert.ok(!existsSync(used) && existsSync(unused));
});

test("uninstalling can delete the data, but not where a link points", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  const folder = join(s.home, ".config", "gitaway");
  const target = join(s.home, "dotfiles.json");
  write(target, `{ "roots": [], "devices": [] }`);
  mkdirSync(folder, { recursive: true });
  symlinkSync(target, join(folder, "config.json"));
  write(join(s.env.XDG_STATE_HOME!, "gitaway", "commits.jsonl"), "");
  write(join(s.env.XDG_STATE_HOME!, "gitaway", "other.txt"), "mine");
  await s.run();
  const questions: string[] = [];

  await s.remove(async (question) => questions.push(question) > 0);

  assert.match(questions[0]!, /paired again/);
  assert.ok(!existsSync(folder) && existsSync(target));
  assert.deepEqual(readdirSync(join(s.env.XDG_STATE_HOME!, "gitaway")), ["other.txt"]);
  assert.match(s.messages.at(-1)!, /paired again/);
});

test("a service that can't be stopped is not removed", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  await s.run();
  const before = s.snapshot();
  s.setState({ fail: ["disable"] });

  await assert.rejects(s.remove(), /nothing was removed/);

  assert.deepEqual(s.snapshot(), before);
});

test("gitaway starts the service and opens the page", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  const opened = join(s.folder, "opened");
  write(join(s.folder, "fake bin", "xdg-open"), `#!/bin/sh\ncp "$1" '${opened}'\n`, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = s.env.PATH;
  t.after(() => (process.env.PATH = oldPath));
  mkdirSync(s.env.XDG_RUNTIME_DIR!, { mode: 0o700 });
  const asked: string[] = [];
  let pagePort = await getFreePort();
  // As systemd would do
  const run: Runner = async (command, args, options) => {
    asked.push(`${command} ${args.join(" ")}`);
    if (args[1] === "start") {
      const page = await startPageServer({
        port: pagePort, runtimeDir: s.env.XDG_RUNTIME_DIR, access: new PageAccess(), app: () => {}, log: () => {},
      });
      t.after(() => page!.stop());
    }
    return runCommand(command, args, options);
  };
  const open = () => openFromCommand({ env: s.env, run, isTty: false, pagePort, log: (message) => s.messages.push(message) });

  assert.equal(await open(), 0);
  assert.deepEqual(asked, ["systemctl --user start gitaway"]);
  assert.match(readFileSync(opened, "utf8"), /#code=/);
  // Already running
  assert.equal(await open(), 0);
  assert.equal(asked.length, 1);
  // The link is only for a terminal, not for a log
  assert.doesNotMatch(s.messages.join("\n"), /#code=/);
});

test("from the menu, what fails is said in a notification", { timeout: 20_000 }, async (t) => {
  const s = await setUp(t);
  const notified = join(s.folder, "notified");
  write(join(s.folder, "fake bin", "notify-send"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${notified}'\n`, 0o755);
  t.mock.method(console, "error", () => {});

  // Started, but the page never appears
  const code = await openFromCommand({ env: s.env, isTty: false, pagePort: 1, clock: s.clock, log: () => {} });

  assert.equal(code, 1);
  assert.match(readFileSync(notified, "utf8"), /^gitaway\ngitaway could not be started.*journalctl --user -u gitaway\n$/);
  assert.ok(s.commands().includes("systemctl start gitaway"));

  rmSync(notified);
  s.setState({ fail: ["start"] });
  assert.equal(await openFromCommand({ env: s.env, isTty: true, pagePort: 1, clock: s.clock, log: () => {} }), 1);
  assert.ok(!existsSync(notified));
});
