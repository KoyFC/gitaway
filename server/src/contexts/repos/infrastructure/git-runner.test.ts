import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { GitTimeoutError } from "#contexts/repos/domain/repo.errors.js";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";

const temp = createTempDir();
const repo = new TestRepo(join(temp.path, "repo"));
after(() => temp.remove());

test("output over the limit is cut without failing", async () => {
  repo.write("big.txt", "x".repeat(500_000));
  repo.git("add", "-A");

  const output = await new GitRunner().run(repo.path, ["show", ":big.txt"], { maxBytes: 1000 });

  assert.equal(output.stdout.length, 1000);
  assert.equal(output.truncated, true);
});

test("a slow git is killed", async () => {
  await assert.rejects(new GitRunner(1).run(repo.path, ["status"], { maxBytes: 1000 }), GitTimeoutError);
});

test("exit codes are errors unless they are expected", async () => {
  const args = ["config", "--get", "missing.key"];

  await assert.rejects(new GitRunner().run(repo.path, args, { maxBytes: 1000 }), /git config failed with code 1/);
  assert.equal((await new GitRunner().run(repo.path, args, { maxBytes: 1000, okCodes: [1] })).code, 1);
});

test("inherited GIT_ variables don't redirect git to another repo", async () => {
  process.env.GIT_DIR = "/nonexistent";
  try {
    const { stdout } = await new GitRunner().run(repo.path, ["rev-parse", "--show-toplevel"], { maxBytes: 1000 });
    assert.equal(stdout.toString(), `${repo.path}\n`);
  } finally {
    delete process.env.GIT_DIR;
  }
});

// An alias lets a test run a shell script as if it was a git command
// Scripts start their background processes before printing, so that a signal sent because
// of the output reaches them too
function shell(script: string): [string, string][] {
  return [["alias.script", `!${script}`]];
}

async function waitFor(path: string): Promise<void> {
  while (!existsSync(path)) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// A repo where adding f.slow never ends by itself
function createSlowRepo(name: string): TestRepo {
  const slow = new TestRepo(join(temp.path, name));
  slow.git("config", "filter.slow.clean", "sleep 60");
  slow.write(".gitattributes", "*.slow filter=slow\n");
  slow.write("f.slow", "data\n");
  return slow;
}

const ADD_ARGS = ["update-index", "--add", "-z", "--stdin"];
const ADD_OPTIONS = { maxBytes: 1000, write: true, input: "f.slow\0" };

test("the input is sent to git, which can end without reading it", async () => {
  const runner = new GitRunner();

  const { stdout } = await runner.run(repo.path, ["hash-object", "--stdin"], { maxBytes: 100, input: "hello\n" });
  assert.equal(stdout.toString(), "ce013625030ba8dba906f756967f9e9ca394464a\n");

  const unread = { maxBytes: 100, input: "x".repeat(5_000_000) };
  await runner.run(repo.path, ["rev-parse", "--git-dir"], unread);
});

test("another index can be used instead of the one of the repo", async () => {
  repo.write("indexed.txt", "a\n");
  repo.git("add", "-A");
  const options = { maxBytes: 1000, indexFile: join(temp.path, "other-index") };

  assert.equal((await new GitRunner().run(repo.path, ["ls-files"], options)).stdout.toString(), "");
});

test("writes have their own settings, and hooks are only found when asked", async () => {
  const runner = new GitRunner();
  async function get(key: string, options: { write?: boolean; keepHooksPath?: boolean } = {}) {
    const args = ["config", "--get", key];
    const { stdout } = await runner.run(repo.path, args, { maxBytes: 1000, okCodes: [1], ...options });
    return stdout.toString().trimEnd();
  }

  assert.equal(await get("core.bigFileThreshold"), "16m");
  assert.equal(await get("core.bigFileThreshold", { write: true }), "");
  assert.equal(await get("user.useConfigOnly"), "");
  assert.equal(await get("user.useConfigOnly", { write: true }), "true");
  assert.equal(await get("i18n.commitEncoding", { write: true }), "UTF-8");
  assert.equal(await get("core.hooksPath", { write: true }), "/dev/null");
  assert.equal(await get("core.hooksPath", { keepHooksPath: true }), "");

  const env = { maxBytes: 100, write: true, config: shell('printf %s "$SSH_ASKPASS_REQUIRE"') };
  assert.equal((await runner.run(repo.path, ["script"], env)).stdout.toString(), "never");
});

test("a slow write is ended without leaving its lock", { timeout: 10_000 }, async () => {
  const slow = createSlowRepo("slow");

  await assert.rejects(new GitRunner(10_000, 500).run(slow.path, ADD_ARGS, ADD_OPTIONS), GitTimeoutError);
  assert.equal(existsSync(join(slow.path, ".git/index.lock")), false);
});

test("an aborted write is ended without leaving its lock", { timeout: 10_000 }, async () => {
  const slow = createSlowRepo("aborted");
  const lock = join(slow.path, ".git/index.lock");
  const abort = new AbortController();
  const running = new GitRunner().run(slow.path, ADD_ARGS, { ...ADD_OPTIONS, signal: abort.signal });
  const rejected = assert.rejects(running, /git update-index was aborted/);
  await waitFor(lock);
  abort.abort();

  await rejected;
  assert.equal(existsSync(lock), false);
});

test("git is not started if it was already aborted", async () => {
  const options = { maxBytes: 100, write: true, signal: AbortSignal.abort() };

  await assert.rejects(new GitRunner().run(repo.path, ["config", "test.started", "yes"], options), /aborted/);
  assert.throws(() => repo.git("config", "--get", "test.started"));
});

// SIGKILL can't be caught, and the call must wait for whatever takes its time to end
test("writes are ended with SIGTERM and awaited, also with too much output", { timeout: 10_000 }, async () => {
  const script = (marker: string) => shell(`trap 'sleep 0.2; touch ${marker}; exit 1' TERM; sleep 60 & echo output; wait`);
  const runner = new GitRunner(10_000, 500);

  const options = { maxBytes: 100, write: true, config: script("timed-out") };
  await assert.rejects(runner.run(repo.path, ["script"], options), GitTimeoutError);
  assert.ok(existsSync(join(repo.path, "timed-out")));

  // With the default timeout, so that only the output ends it
  const cut = { maxBytes: 1, write: true, config: script("truncated") };
  const output = await new GitRunner().run(repo.path, ["script"], cut);
  assert.equal(output.truncated, true);
  assert.ok(existsSync(join(repo.path, "truncated")));
});

test("a write with too much output that also takes too long fails", { timeout: 10_000 }, async () => {
  const config = shell("trap 'sleep 1; exit 1' TERM; sleep 60 & echo output; wait");

  const running = new GitRunner(10_000, 500).run(repo.path, ["script"], { maxBytes: 1, write: true, config });
  await assert.rejects(running, GitTimeoutError);
});

test("a write is told to end until what it starts ends too", { timeout: 10_000 }, async () => {
  // Starts a program after the signal, as one that was just being started would be
  const config = shell("trap 'sleep 60 & exit 1' TERM; sleep 60 & echo output; wait");

  const output = await new GitRunner().run(repo.path, ["script"], { maxBytes: 1, write: true, config });
  assert.equal(output.truncated, true);
});

test("a write that ended well is not reported as a failure", { timeout: 10_000 }, async () => {
  // git ends at once, but what it leaves behind keeps the output open until the timeout
  const options = { maxBytes: 100, write: true, config: shell("sleep 60 &") };

  assert.equal((await new GitRunner(10_000, 500).run(repo.path, ["script"], options)).code, 0);
});
