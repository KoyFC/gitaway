import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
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

async function getId(name: string): Promise<string> {
  const { body } = await get("/api/repos");
  return body.repos.find((repo: { name: string }) => repo.name === name).id;
}

async function getStatus(name: string) {
  const { status, body } = await get("/api/status", { repo: await getId(name) });
  assert.equal(status, 200);
  return body;
}

test("staged, unstaged and untracked changes are told apart", async () => {
  const repo = new TestRepo(join(root, "changes"));
  for (const name of ["both", "staged", "unstaged", "deleted", "deleted-staged", "kept", "old name", "same"]) {
    repo.write(`${name}.txt`, `content of ${name}\n`);
  }
  repo.write(".gitignore", "ignored.txt\n");
  repo.commitAll();

  repo.write("both.txt", "1\n");
  repo.write("staged.txt", "1\n");
  repo.git("mv", "old name.txt", "ñandú nuevo.txt");
  repo.git("rm", "-q", "deleted-staged.txt");
  repo.git("rm", "-q", "--cached", "kept.txt");
  repo.git("add", "both.txt", "staged.txt");
  repo.write("both.txt", "2\n");
  repo.write("unstaged.txt", "1\n");
  rmSync(join(repo.path, "deleted.txt"));
  repo.write("folder/new file.txt", "new\n");
  repo.write("ignored.txt", "secret\n");

  const body = await getStatus("changes");

  assert.equal(body.branch, "main");
  assert.equal(body.total, 8);
  assert.equal(body.truncated, false);
  assert.deepEqual(
    Object.fromEntries(body.files.map(({ path, ...rest }: { path: string }) => [path, rest])),
    {
      "both.txt": { staged: "modified", unstaged: "modified" },
      "staged.txt": { staged: "modified", unstaged: null },
      "unstaged.txt": { staged: null, unstaged: "modified" },
      "deleted.txt": { staged: null, unstaged: "deleted" },
      "deleted-staged.txt": { staged: "deleted", unstaged: null },
      "kept.txt": { staged: "deleted", unstaged: "untracked" },
      "ñandú nuevo.txt": { oldPath: "old name.txt", staged: "renamed", unstaged: null },
      "folder/new file.txt": { staged: null, unstaged: "untracked" },
    },
  );
});

test("repos without commits", async () => {
  const repo = new TestRepo(join(root, "no-commits"));
  assert.deepEqual(await getStatus("no-commits"), { branch: "main", files: [], total: 0, truncated: false });

  repo.write("a.txt", "a\n");
  repo.git("add", "a.txt");
  repo.write("b.txt", "b\n");

  assert.deepEqual((await getStatus("no-commits")).files, [
    { path: "a.txt", staged: "added", unstaged: null },
    { path: "b.txt", staged: null, unstaged: "untracked" },
  ]);
});

test("conflicts", async () => {
  const repo = new TestRepo(join(root, "conflict"));
  repo.write("a.txt", "base\n");
  repo.commitAll();
  repo.git("checkout", "-q", "-b", "other");
  repo.write("a.txt", "other\n");
  repo.commitAll();
  repo.git("checkout", "-q", "main");
  repo.write("a.txt", "main\n");
  repo.commitAll();
  assert.throws(() => repo.git("merge", "other"));

  assert.deepEqual((await getStatus("conflict")).files, [{ path: "a.txt", staged: null, unstaged: "conflicted" }]);
});

test("long lists are cut and say so", async () => {
  const many = new TestRepo(join(root, "many"));
  for (let i = 0; i < 250; i++) {
    many.write(`${i}.txt`, "");
  }
  const longPaths = new TestRepo(join(root, "long-paths"));
  for (let i = 0; i < 100; i++) {
    longPaths.write(`${"a".repeat(250)}/${"b".repeat(250)}/${"c".repeat(250)}/${"d".repeat(240)}${i}`, "");
  }

  const manyBody = await getStatus("many");
  assert.equal(manyBody.files.length, 200);
  assert.equal(manyBody.total, 250);
  assert.equal(manyBody.truncated, true);

  const longBody = await getStatus("long-paths");
  assert.ok(longBody.files.length < 100);
  assert.ok(JSON.stringify(longBody).length < 66 * 1024);
  assert.equal(longBody.total, 100);
  assert.equal(longBody.truncated, true);
});

test("invalid and unknown repos", async () => {
  for (const repo of ["", "../outside", "/etc", "ABCDEF012345"]) {
    assert.deepEqual(await get("/api/status", { repo }), {
      status: 400,
      body: { message: "repo must be an id from /api/repos" },
    });
  }
  assert.equal((await get("/api/status")).status, 400);
  assert.deepEqual(await get("/api/status", { repo: "0123456789ab" }), {
    status: 404,
    body: { message: "Repo not found" },
  });
});

test("a repo replaced with a symbolic link after the search is not followed", async () => {
  const outside = new TestRepo(join(temp.path, "outside"));
  outside.write("secret.txt", "secret\n");
  const repo = new TestRepo(join(root, "swapped"));
  const id = await getId("swapped");
  renameSync(repo.path, join(temp.path, "swapped-old"));
  symlinkSync(outside.path, repo.path);

  assert.equal((await get("/api/status", { repo: id })).status, 404);
});

test("programs set in the repo are not run and the index is not written", async () => {
  const repo = new TestRepo(join(root, "programs"));
  repo.write(".gitattributes", "*.txt filter=evil.one\n*.md filter=evil=two\n");
  repo.write("a.txt", "a\n");
  repo.write("b.md", "b\n");
  repo.commitAll();

  const markers = ["fsmonitor", "clean", "process"].map((name) => join(temp.path, `ran-${name}`));
  const [fsmonitor, clean, process] = markers.map((marker) => `touch '${marker}'; cat`);
  repo.git("config", "core.fsmonitor", fsmonitor ?? "");
  repo.git("config", "filter.evil.one.clean", clean ?? "");
  repo.git("config", "filter.evil.one.required", "true");
  repo.git("config", "filter.evil=two.process", process ?? "");
  // Same size, so git has to read the files to compare them
  repo.write("a.txt", "b\n");
  repo.write("b.md", "c\n");
  const index = readFileSync(join(repo.path, ".git", "index"));

  const { files } = await getStatus("programs");

  assert.deepEqual(files.map(({ path }: { path: string }) => path), ["a.txt", "b.md"]);
  assert.deepEqual(markers.map((marker) => existsSync(marker)), [false, false, false]);
  assert.deepEqual(readFileSync(join(repo.path, ".git", "index")), index);

  // Without our settings they do run, so the check above means something
  repo.git("status");
  assert.deepEqual(markers.map((marker) => existsSync(marker)), [true, true, true]);
});

test("a slow git is a 504", async () => {
  const id = await getId("changes");
  const slow = await startTestServer([root], new GitRunner(1));
  try {
    assert.deepEqual(await slow.get("/api/status", { repo: id }), {
      status: 504,
      body: { message: "Git took too long to answer" },
    });
  } finally {
    slow.close();
  }
});
