import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
const root = join(temp.path, "root");
mkdirSync(root);
const { get, close } = await startTestServer([root]);
after(() => {
  close();
  temp.remove();
});

test("GET /api/repos lists the repos inside the roots and nothing else", async () => {
  new TestRepo(join(root, "empty"));

  const detached = new TestRepo(join(root, "año nuevo"));
  detached.write("a.txt", "a\n");
  detached.commitAll();
  detached.git("checkout", "-q", "--detach");

  const app = new TestRepo(join(root, "app"));
  app.git("checkout", "-q", "-b", "feat/x");
  new TestRepo(join(root, "app", "libs", "core"));

  new TestRepo(join(root, "app", "node_modules", "hidden"));
  new TestRepo(join(root, "1", "2", "3", "4", "too-deep"));
  const outside = new TestRepo(join(temp.path, "outside"));
  symlinkSync(outside.path, join(root, "link"));
  mkdirSync(join(root, "linked-git"));
  symlinkSync(join(outside.path, ".git"), join(root, "linked-git", ".git"));
  mkdirSync(join(root, "broken", ".git"), { recursive: true });
  // Its files are really the ones in "outside"
  new TestRepo(join(root, "moved")).git("config", "core.worktree", outside.path);

  const { status, body } = await get("/api/repos");

  assert.equal(status, 200);
  assert.equal(body.truncated, false);
  assert.deepEqual(
    body.repos.map(({ name, branch }: { name: string; branch: string | null }) => [name, branch]),
    [["año nuevo", null], ["app", "feat/x"], ["app/libs/core", "main"], ["empty", "main"]],
  );
  assert.ok(body.repos.every(({ id }: { id: string }) => /^[0-9a-f]{12}$/.test(id)));
  assert.ok(!JSON.stringify(body).includes(temp.path));
});

test("GET /api/repos tells whether the device can write", async () => {
  // Without "write" in its config, a device can only read
  assert.equal((await get("/api/repos")).body.canWrite, false);

  const writer = await startTestServer([root], undefined, { write: true });
  try {
    assert.equal((await writer.get("/api/repos")).body.canWrite, true);
  } finally {
    writer.close();
  }
});

test("ids stay the same after a restart", async () => {
  const restarted = await startTestServer([root]);
  try {
    assert.deepEqual((await restarted.get("/api/repos")).body, (await get("/api/repos")).body);
  } finally {
    restarted.close();
  }
});

test("a submodule or worktree, where .git is a file, is a repo too", async () => {
  const main = new TestRepo(join(root, "main"));
  main.write("a.txt", "a\n");
  main.commitAll();
  main.git("worktree", "add", "-q", "-b", "side", join(root, "side"));
  mkdirSync(join(root, "fake"));
  writeFileSync(join(root, "fake", ".git"), "not a real git file");

  const { body } = await get("/api/repos");
  const names = body.repos.map(({ name }: { name: string }) => name);

  assert.ok(names.includes("side"));
  assert.ok(!names.includes("fake"));
});
