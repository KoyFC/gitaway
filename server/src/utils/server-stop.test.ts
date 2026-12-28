import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { generateDeviceKey, hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { getFreePort, sleep } from "#utils/test-pairing-client.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";

// Stopping the real server, in its own process, while it commits

const temp = createTempDir();
after(() => temp.remove());
const serverFolder = fileURLToPath(new URL("../../", import.meta.url));

// Stands for gpg, after whatever each test does before signing
const SIGN = `cat >/dev/null
printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' '' 'fake' '-----END PGP SIGNATURE-----'
printf '[GNUPG:] SIG_CREATED D\\n' >&2`;

// Waits, without a time that could be too short, until the other one creates the file
// It also ends if the folder of the test is removed, so that nothing is left running
const waitScript = (file: string) =>
  `while [ ! -e '${file}' ] && [ -d '${dirname(file)}' ]; do sleep 0.02; done`;

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await condition())) {
    await sleep(10);
  }
}

function isRefused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(true));
  });
}

let count = 0;

// A repo whose commits are signed by the script, and a server that lets a device commit in it
async function start(t: TestContext, signer: string, gitWrapper?: string) {
  const folder = join(temp.path, `server-${++count}`);
  const files = (name: string) => join(folder, name);
  const run = files("run");
  const tmp = files("tmp");
  const bin = files("bin");
  for (const path of [run, tmp, bin]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }

  const repo = new TestRepo(join(folder, "repos", "app"));
  repo.write("a.txt", "a\n");
  repo.commitAll();
  repo.write("a.txt", "changed\n");
  const program = files("gpg");
  writeFileSync(program, `#!/bin/sh\n${signer}\n`, { mode: 0o755 });
  repo.git("config", "gpg.program", program);
  repo.git("config", "commit.gpgsign", "true");
  if (gitWrapper !== undefined) {
    writeFileSync(join(bin, "git"), `#!/bin/sh\n${gitWrapper}\n`, { mode: 0o755 });
  }

  const key = generateDeviceKey();
  const configPath = files("config.json");
  writeFileSync(configPath, JSON.stringify({
    roots: [join(folder, "repos")], devices: [{ name: "3ds", keyHash: hashDeviceKey(key), write: true }],
  }));
  const port = await getFreePort();
  const pagePort = await getFreePort();
  const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "src/index.ts"], {
    cwd: serverFolder,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: folder,
      XDG_CONFIG_HOME: folder,
      XDG_RUNTIME_DIR: run,
      TMPDIR: tmp,
      GITAWAY_CONFIG: configPath,
      GITAWAY_PORT: String(port),
      GITAWAY_PAGE_PORT: String(pagePort),
    },
    // Its own process group, to signal it as a terminal does
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (text: string) => (output += text));
  }
  const exited = once(child, "exit") as Promise<[number | null, string | null]>;
  t.after(() => {
    child.kill("SIGKILL");
  });
  await until(() => output.includes("API listening") && output.includes("Local page ready"));

  async function request(path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  }
  const id: string = (await request("/api/repos")).body.repos[0].id;
  const { snapshot, files: changed } = (await request(`/api/status?repo=${id}`)).body;
  // A commit of the changed file, each one with its own operation
  const commit = () => request("/api/commit", {
    repo: id, snapshot, files: [changed[0].version], message: "From the console", operation: randomBytes(16).toString("hex"),
  });

  const history = files("commits.jsonl");
  // What is left once the server has ended
  async function assertEnded(): Promise<void> {
    assert.deepEqual(await exited, [0, null], output);
    assert.ok(!existsSync(join(repo.path, ".git", "index.lock")), "index.lock");
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gitaway-commit-")), []);
    assert.deepEqual(readdirSync(join(run, "gitaway")), []);
  }
  const assertNothingCommitted = () => {
    assert.equal(repo.git("rev-list", "--count", "HEAD").trimEnd(), "1");
    assert.equal(repo.git("status", "--porcelain"), " M a.txt\n");
    assert.ok(!existsSync(history));
  };
  const assertCommitted = (hash: string) => {
    assert.equal(repo.git("rev-parse", "--short", "HEAD").trimEnd(), hash);
    assert.equal(repo.git("status", "--porcelain"), "");
    assert.equal(JSON.parse(readFileSync(history, "utf8")).hash, repo.git("rev-parse", "HEAD").trimEnd());
  };

  const signal = (name: NodeJS.Signals) => child.kill(name);
  // As Ctrl+C: to the whole group of the server
  const signalGroup = (name: NodeJS.Signals) => process.kill(-child.pid!, name);

  return { port, commit, exited, signal, signalGroup, assertEnded, assertNothingCommitted, assertCommitted };
}

const STOPPING = { status: 503, body: { message: "gitaway is stopping on the PC. Try again in a moment", code: "stopping" } };

test("a signal while signing gives up the commit, and the queued one", { timeout: 30_000 }, async (t) => {
  const marker = join(temp.path, "signing");
  const server = await start(t, `touch '${marker}'\nsleep 60\n${SIGN}`);

  const signing = server.commit();
  await until(() => existsSync(marker));
  // Waits its turn behind the other one
  const queued = server.commit();
  await sleep(100);
  server.signal("SIGTERM");

  assert.deepEqual(await signing, STOPPING);
  assert.deepEqual(await queued, STOPPING);
  await server.assertEnded();
  server.assertNothingCommitted();
});

// Holds the move of the branch, which comes after the index is written
const holdBranch = (folder: string) => {
  const moving = join(folder, "moving");
  const release = join(folder, "release");
  const wrapper = `case "$*" in *update-ref*) touch '${moving}'; ${waitScript(release)};; esac
PATH='${process.env.PATH}' exec git "$@"`;
  return { moving, release, wrapper };
};

test("a commit whose index is written ends and is answered", { timeout: 30_000 }, async (t) => {
  const hold = holdBranch(temp.path);
  const server = await start(t, SIGN, hold.wrapper);

  const committing = server.commit();
  await until(() => existsSync(hold.moving));
  server.signal("SIGTERM");
  // No new connections, but it waits for the commit
  await until(() => isRefused(server.port));
  writeFileSync(hold.release, "");

  const { status, body } = await committing;
  assert.equal(status, 201, JSON.stringify(body));
  await server.assertEnded();
  server.assertCommitted(body.hash);
});

test("Ctrl+C, which arrives more than once, ends as one signal", { timeout: 30_000 }, async (t) => {
  const folder = join(temp.path, "interrupt");
  mkdirSync(folder);
  const hold = holdBranch(folder);
  const server = await start(t, SIGN, hold.wrapper);

  const committing = server.commit();
  await until(() => existsSync(hold.moving));
  server.signalGroup("SIGINT");
  await sleep(20);
  server.signalGroup("SIGINT");
  await until(() => isRefused(server.port));
  writeFileSync(hold.release, "");

  const { status, body } = await committing;
  assert.equal(status, 201, JSON.stringify(body));
  await server.assertEnded();
  server.assertCommitted(body.hash);
});

test("a second signal ends at once, with an error", { timeout: 30_000 }, async (t) => {
  const folder = join(temp.path, "twice");
  mkdirSync(folder);
  const hold = holdBranch(folder);
  const server = await start(t, SIGN, hold.wrapper);
  // git goes on, and it must not stay waiting after the test
  t.after(() => writeFileSync(hold.release, ""));

  const committing = assert.rejects(server.commit());
  await until(() => existsSync(hold.moving));
  server.signal("SIGTERM");
  await until(() => isRefused(server.port));
  // Later than the ones that count as the same
  await sleep(600);
  server.signal("SIGTERM");

  await committing;
  assert.deepEqual(await server.exited, [1, null]);
});
