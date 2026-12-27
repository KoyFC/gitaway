import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import type { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { GitWriteClient } from "#contexts/repos/infrastructure/git-write.client.js";

test("a write that is cut for too much output is a failure", async () => {
  const runner = { run: async () => ({ stdout: Buffer.alloc(0), code: null, truncated: true }) };
  const gitClient = { getDisabledFilters: async () => [] };
  const client = new GitWriteClient(runner as unknown as GitRunner, gitClient as unknown as GitClient);

  await assert.rejects(client.readTree("/repo", null, "/index"), /cut because of too much output/);
  await assert.rejects(client.addToIndex("/repo", ["a.txt"], "/index"), /cut because of too much output/);
  await assert.rejects(client.removeFromIndex("/repo", ["a.txt"], "/index"), /cut because of too much output/);
  await assert.rejects(client.listIndex("/repo", ["a.txt"], "/index"), /cut because of too much output/);
  await assert.rejects(client.writeIndex("/repo", []), /cut because of too much output/);
});
