import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { RepoLocationFilesystemRepository } from "#contexts/repos/infrastructure/repo-location.filesystem.repository.js";
import { createTempDir } from "#utils/test-repo.js";

const temp = createTempDir();
after(() => temp.remove());

// The search only looks for .git, so an empty one is enough
function createRoot(name: string, ...repos: string[]): string {
  const root = join(temp.path, name);
  mkdirSync(root, { recursive: true });
  for (const repo of repos) {
    mkdirSync(join(root, repo, ".git"), { recursive: true });
  }
  return root;
}

// What the apps keep, so it can't change between versions
function expectedId(root: string, relativePath: string): string {
  return createHash("sha256").update(`${realpathSync(root)}\0${relativePath}`).digest("hex").slice(0, 12);
}

async function names(repository: RepoLocationFilesystemRepository): Promise<string[]> {
  return (await repository.findAll()).map(({ name }) => name);
}

test("folders are added and removed without restarting", async () => {
  const first = createRoot("first", "app");
  const second = createRoot("second", "web");
  const repository = new RepoLocationFilesystemRepository([]);
  assert.deepEqual(await names(repository), []);

  repository.setRoots([first, second]);
  assert.deepEqual(await names(repository), ["app", "web"]);
  const id = expectedId(second, "web");
  assert.equal((await repository.findById(id))?.name, "web");

  repository.setRoots([first]);
  assert.equal(await repository.findById(id), null);
  assert.deepEqual(await names(repository), ["app"]);
});

test("a change of folders during a search makes it start again", async () => {
  const old = createRoot("old", "gone");
  const next = createRoot("next", "kept");
  const repository = new RepoLocationFilesystemRepository([old]);

  const search = repository.findAll();
  repository.setRoots([next]);

  assert.deepEqual((await search).map(({ name }) => name), ["kept"]);
  assert.equal(await repository.findById(expectedId(old, "gone")), null);
});

test("a missing folder is skipped and said once, until it is fine again", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const present = createRoot("present", "app");
  const missing = join(temp.path, "missing");
  const repository = new RepoLocationFilesystemRepository([missing, present]);

  assert.deepEqual(await names(repository), ["app"]);
  assert.deepEqual(await names(repository), ["app"]);
  assert.equal(warn.mock.callCount(), 1);

  createRoot("missing", "later");
  assert.deepEqual(await names(repository), ["app", "later"]);

  rmSync(missing, { recursive: true });
  assert.deepEqual(await names(repository), ["app"]);
  assert.equal(warn.mock.callCount(), 2);
});

test("a root that is a file is skipped and said", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const root = createRoot("beside", "app");
  const file = join(temp.path, "file");
  writeFileSync(file, "not a folder");

  assert.deepEqual(await names(new RepoLocationFilesystemRepository([file, root])), ["app"]);
  assert.equal(warn.mock.callCount(), 1);
});

test("ids come from the real path of the folder, also through a symbolic link", async () => {
  const root = createRoot("real", ".", "nested/app");
  const link = join(temp.path, "link");
  symlinkSync(root, link);

  for (const folder of [root, link]) {
    const locations = await new RepoLocationFilesystemRepository([folder]).findAll();

    assert.deepEqual(
      locations.map(({ id, name }) => [id, name]),
      [[expectedId(root, "nested/app"), "nested/app"], [expectedId(root, ""), "real"]],
    );
  }
});
