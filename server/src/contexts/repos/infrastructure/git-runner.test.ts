import assert from "node:assert/strict";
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
