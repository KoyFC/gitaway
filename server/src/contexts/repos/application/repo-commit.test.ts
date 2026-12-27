import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { after, test, type TestContext } from "node:test";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
const root = join(temp.path, "root");
mkdirSync(root);
// So that the temporary folders of the commits can be counted
const tmp = join(temp.path, "tmp");
mkdirSync(tmp);
process.env.TMPDIR = tmp;
// git would take the email from it
delete process.env.EMAIL;
const server = await startTestServer([root], undefined, { write: true });
const { get, post, close } = server;
after(() => {
  close();
  temp.remove();
});

function createRepo(name: string, files: Record<string, string> = { "a.txt": "a\n", "b.txt": "b\n" }): TestRepo {
  const repo = new TestRepo(join(root, name));
  for (const [path, content] of Object.entries(files)) {
    repo.write(path, content);
  }
  if (Object.keys(files).length > 0) {
    repo.commitAll();
  }
  return repo;
}

// A repo with a change staged and another one not staged
function createStaged(name: string): TestRepo {
  const repo = createRepo(name);
  stageChange(repo, "staged\n");
  repo.write("b.txt", "not staged\n");
  return repo;
}

function stageChange(repo: TestRepo, content: string): void {
  repo.write("a.txt", content);
  repo.git("add", "a.txt");
}

const ids = new Map<string, string>();

async function getId(name: string): Promise<string> {
  if (!ids.has(name)) {
    const { body } = await get("/api/repos");
    body.repos.forEach((repo: { name: string; id: string }) => ids.set(repo.name, repo.id));
  }
  return ids.get(name) ?? assert.fail(`No repo called ${name}`);
}

async function getSnapshot(name: string): Promise<string> {
  const { status, body } = await get("/api/status", { repo: await getId(name) });
  assert.equal(status, 200);
  return body.snapshot;
}

function newOperation(): string {
  return randomBytes(16).toString("hex");
}

type Fields = { message?: unknown; snapshot?: string; operation?: string; paths?: string[]; files?: unknown };

async function getFiles(name: string): Promise<{ path: string; version: string; blocked: string | null }[]> {
  const { status, body } = await get("/api/status", { repo: await getId(name) });
  assert.equal(status, 200);
  return body.files;
}

// The versions of these files, as the status has them now
async function getVersions(name: string, paths: string[]): Promise<string[]> {
  const files = await getFiles(name);
  return paths.map((path) => files.find((file) => file.path === path)?.version ?? assert.fail(`No file called ${path}`));
}

// "a.txt" is chosen unless other paths are given
async function request(name: string, fields: Fields = {}) {
  return {
    repo: await getId(name),
    snapshot: fields.snapshot ?? (await getSnapshot(name)),
    files: (fields.files as string[]) ?? (await getVersions(name, fields.paths ?? ["a.txt"])),
    message: fields.message ?? "Message",
    operation: fields.operation ?? newOperation(),
  };
}

async function cancel(name: string, operation: string) {
  return post("/api/commit/cancel", { repo: await getId(name), operation });
}

function head(repo: TestRepo): string | null {
  try {
    return repo.git("rev-parse", "--verify", "--quiet", "HEAD").trimEnd();
  } catch {
    return null;
  }
}

function count(repo: TestRepo, ref = "HEAD"): number {
  return head(repo) === null && ref === "HEAD" ? 0 : Number(repo.git("rev-list", "--count", ref));
}

function indexPath(repo: TestRepo): string {
  return resolve(repo.path, repo.git("rev-parse", "--git-path", "index").trimEnd());
}

function indexBytes(repo: TestRepo): Buffer | null {
  return existsSync(indexPath(repo)) ? readFileSync(indexPath(repo)) : null;
}

// The tree that a commit of these paths should have, made by git itself on another index
function expectedTree(repo: TestRepo, paths = ["a.txt"]): string {
  const env = { ...process.env, GIT_INDEX_FILE: join(temp.path, "expected-index"), GIT_LITERAL_PATHSPECS: "1" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo.path, env, encoding: "utf8" });
  git("read-tree", ...(head(repo) === null ? ["--empty"] : ["HEAD"]));
  for (const path of paths) {
    // Removed first, so that a file can take the place of a folder
    git("rm", "-q", "-r", "--cached", "--ignore-unmatch", "--", path);
  }
  // Links included, but not the folders that took the place of a file
  const present = paths.filter((path) => {
    try {
      return !lstatSync(join(repo.path, path)).isDirectory();
    } catch {
      return false;
    }
  });
  const nested = paths.filter((path) => existsSync(join(repo.path, path, ".git")));
  if (present.length + nested.length > 0) {
    git("add", "-f", "--", ...present, ...nested);
  }
  return git("write-tree").trimEnd();
}

// What the index has for each path
function indexEntries(repo: TestRepo): Map<string, string> {
  const lines = repo.git("ls-files", "-z", "--stage").split("\0").slice(0, -1);
  return new Map(lines.map((line) => [line.slice(line.indexOf("\t") + 1), line.slice(0, line.indexOf("\t"))]));
}

function status(repo: TestRepo, ...paths: string[]): string {
  return repo.git("--literal-pathspecs", "status", "--porcelain", "--untracked-files=all", "--", ...paths);
}

function refs(repo: TestRepo): string {
  const symbolic = readFileSync(resolve(repo.path, repo.git("rev-parse", "--git-path", "HEAD").trimEnd()), "utf8");
  return `${symbolic}${repo.git("for-each-ref")}`;
}

function assertNoTemporaryFolder(): void {
  assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("gitaway-commit-")), []);
}

// Asserts that the commit is the expected one, on top of what there was
function assertCommit(repo: TestRepo, hash: string, parent: string | null, tree: string, commits: number): void {
  assert.equal(count(repo), commits);
  assert.equal(hash, repo.git("rev-parse", "--short", "HEAD").trimEnd());
  assert.equal(repo.git("rev-parse", "HEAD^{tree}").trimEnd(), tree);
  const parents = repo.git("rev-list", "--parents", "-n", "1", "HEAD").trimEnd().split(" ").slice(1);
  assert.deepEqual(parents, parent === null ? [] : [parent]);
}

// Commits through the API and checks the result. committed are all the paths that
// the commit changes, which with a rename are more than the chosen ones.
async function expectCommit(
  name: string,
  repo: TestRepo,
  fields: { message?: string; paths?: string[]; committed?: string[] } = {},
) {
  const { paths = ["a.txt"], committed = paths, message } = fields;
  const parent = head(repo);
  const commits = count(repo);
  const tree = expectedTree(repo, committed);
  const others = [...indexEntries(repo)].filter(([path]) => !committed.includes(path));
  const body = await request(name, { paths, ...(message !== undefined && { message }) });

  const { status: code, body: answer } = await post("/api/commit", body);

  assert.equal(code, 201, `${answer.code} ${answer.message}`);
  assertCommit(repo, answer.hash, parent, tree, commits + 1);
  // What was not chosen is as it was, and git on the PC has nothing left of the rest
  assert.deepEqual([...indexEntries(repo)].filter(([path]) => !committed.includes(path)), others);
  assert.equal(status(repo, ...committed), "");
  assertNoTemporaryFolder();
  return { ...body, hash: answer.hash as string };
}

// The commit must be refused without changing the index or any ref
async function expectRejected(name: string, repo: TestRepo, code: string, fields: Fields = {}) {
  const files = await getFiles(name);
  // Without "a.txt" in the status, any version does: the refusal comes first
  const wanted = fields.paths?.map((path) => files.find((file) => file.path === path)!.version)
    ?? [files.find(({ path }) => path === "a.txt")?.version ?? "0".repeat(16)];
  const body = await request(name, { files: wanted, ...fields });
  const index = indexBytes(repo);
  const before = refs(repo);

  const { status, body: answer } = await post("/api/commit", body);

  assert.equal(status, 409, JSON.stringify(answer));
  assert.equal(answer.code, code, answer.message);
  assert.ok(!answer.message.includes(temp.path));
  assert.deepEqual(indexBytes(repo), index);
  assert.equal(refs(repo), before);
  assertNoTemporaryFolder();
  return answer.message as string;
}

type Method = "moveBranch" | "createCommit" | "writeTree" | "writeIndex" | "addToIndex";

// Makes a method wait before running, until release is called
function hold(t: TestContext, method: Method) {
  const client = server.writeClient as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = client[method]!.bind(server.writeClient);
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  let arrive = () => {};
  const reached = new Promise<void>((done) => (arrive = done));
  t.mock.method(client, method, async (...args: unknown[]) => {
    arrive();
    await gate;
    return original(...args);
  });
  return { reached, release };
}

// Runs something just before a method of the write client
function before(t: TestContext, method: Method, action: () => void) {
  const client = server.writeClient as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = client[method]!.bind(server.writeClient);
  t.mock.method(client, method, async (...args: unknown[]) => {
    action();
    return original(...args);
  });
}

// Sends a commit and closes the connection without reading the answer
async function sendAndLeave(body: object): Promise<void> {
  const text = JSON.stringify(body);
  const headers = [
    "POST /api/commit HTTP/1.1",
    "Host: x",
    `Authorization: Bearer ${server.key}`,
    "Content-Type: application/json",
    `Content-Length: ${Buffer.byteLength(text)}`,
  ];
  await new Promise<void>((done) => {
    const socket = connect(Number(new URL(server.baseUrl).port), "127.0.0.1", () => {
      socket.write(`${headers.join("\r\n")}\r\n\r\n${text}`, () => {
        socket.destroy();
        done();
      });
    });
  });
}

async function waitUntil(isDone: () => boolean): Promise<void> {
  while (!isDone()) {
    await new Promise((done) => setTimeout(done, 10));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

test("a commit has the chosen files as they are on the disk, and leaves the rest", { timeout: 30_000 }, async () => {
  const repo = createRepo("normal", { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" });
  stageChange(repo, "added to git\n");
  repo.write("a.txt", "on the disk\n");
  repo.write("b.txt", "added but not chosen\n");
  repo.git("add", "b.txt");
  repo.write("b.txt", "changed after\n");
  repo.write("c.txt", "not added\n");
  repo.write("new.txt", "new\n");
  repo.write("other.txt", "not chosen\n");
  const snapshot = await getSnapshot("normal");
  const index = indexBytes(repo);

  const preview = await get("/api/commit", { repo: await getId("normal"), snapshot });
  assert.deepEqual(preview, { status: 200, body: { branch: "main" } });
  assert.deepEqual(indexBytes(repo), index);

  await expectCommit("normal", repo, { message: "Change a", paths: ["a.txt", "new.txt"] });

  assert.equal(repo.git("log", "-1", "--format=%an <%ae>|%cn <%ce>|%B"), "Test <test@example.com>|Test <test@example.com>|Change a\n\n");
  assert.equal(repo.git("show", "HEAD:a.txt"), "on the disk\n");
  assert.equal(repo.git("show", "HEAD:b.txt"), "b\n");
  assert.equal(repo.git("status", "--porcelain"), "MM b.txt\n M c.txt\n?? other.txt\n");
  assert.equal(readFileSync(join(repo.path, "b.txt"), "utf8"), "changed after\n");
});

test("the first commit of a repo", async () => {
  const repo = createRepo("first", {});
  repo.write("a.txt", "a\n");
  repo.write("b.txt", "b\n");
  repo.write("c.txt", "c\n");
  repo.git("add", "a.txt", "b.txt");

  await expectCommit("first", repo, { paths: ["a.txt", "c.txt"] });

  assert.equal(repo.git("status", "--porcelain"), "A  b.txt\n");
});

test("renames, deletions, links, modes and intents to add are committed", { timeout: 30_000 }, async () => {
  const repo = createRepo("kinds", {
    "old.txt": "1\n2\n3\n",
    "gone.txt": "g\n",
    "removed.txt": "r\n",
    "kept.txt": "k\n",
    "run.sh": "ls\n",
  });
  repo.git("rm", "-q", "--cached", "kept.txt");
  repo.write("kept.txt", "changed\n");
  repo.git("mv", "old.txt", "new.txt");
  rmSync(join(repo.path, "gone.txt"));
  repo.git("rm", "-q", "removed.txt");
  chmodSync(join(repo.path, "run.sh"), 0o755);
  symlinkSync("new.txt", join(repo.path, "link"));
  repo.write("later.txt", "later\n");
  repo.git("add", "-N", "later.txt");
  const paths = ["new.txt", "gone.txt", "removed.txt", "kept.txt", "run.sh", "link", "later.txt"];

  await expectCommit("kinds", repo, { paths, committed: [...paths, "old.txt"] });

  assert.deepEqual(repo.git("ls-tree", "--name-only", "HEAD").split("\n").filter(Boolean), ["kept.txt", "later.txt", "link", "new.txt", "run.sh"]);
  assert.match(repo.git("ls-tree", "HEAD", "link", "run.sh"), /^120000 .*\n100755 /);
  assert.equal(repo.git("status", "--porcelain"), "");
});

test("a file takes the place of a folder, and a folder that of a file", { timeout: 30_000 }, async () => {
  const toFile = createRepo("to-file", { "d/b.txt": "b\n" });
  rmSync(join(toFile.path, "d"), { recursive: true });
  toFile.write("d", "file\n");
  await expectCommit("to-file", toFile, { paths: ["d", "d/b.txt"] });

  const toFolder = createRepo("to-folder", { "d": "d\n" });
  rmSync(join(toFolder.path, "d"));
  toFolder.write("d/b.txt", "b\n");
  await expectCommit("to-folder", toFolder, { paths: ["d/b.txt", "d"] });
});

test("a file and a folder with the same name must be chosen together", { timeout: 60_000 }, async () => {
  const toFile = createRepo("half-file", { "d/b.txt": "b\n" });
  rmSync(join(toFile.path, "d"), { recursive: true });
  toFile.write("d", "file\n");
  // The deletion is not chosen, whether git has it or not
  const message = await expectRejected("half-file", toFile, "not-supported", { paths: ["d"] });
  assert.equal(message, "A file and a folder have the same name. Check both, or commit on the PC");
  toFile.git("add", "-A");
  await expectRejected("half-file", toFile, "not-supported", { paths: ["d"] });

  const toFolder = createRepo("half-folder", { "d": "d\n" });
  rmSync(join(toFolder.path, "d"));
  toFolder.write("d/b.txt", "b\n");
  await expectRejected("half-folder", toFolder, "not-supported", { paths: ["d/b.txt"] });

  // Only git has the file that is in the way
  const onlyInIndex = createRepo("half-index", { "a.txt": "a\n" });
  onlyInIndex.write("d/b.txt", "b\n");
  onlyInIndex.git("add", "d/b.txt");
  rmSync(join(onlyInIndex.path, "d"), { recursive: true });
  onlyInIndex.write("d", "file\n");
  await expectRejected("half-index", onlyInIndex, "not-supported", { paths: ["d"] });
});

test("a renamed file and a new one with its old name", { timeout: 60_000 }, async () => {
  const content = "1\n2\n3\n4\n5\n";
  // The files of the commit, and what git on the PC has left
  for (const [name, paths, files, left] of [
    ["only-rename", ["bar"], { bar: content }, "?? foo\n"],
    ["only-new", ["foo"], { foo: "new\n" }, "A  bar\n"],
    ["both-names", ["foo", "bar"], { bar: content, foo: "new\n" }, ""],
  ] as const) {
    const repo = createRepo(name, { foo: content });
    repo.git("mv", "foo", "bar");
    repo.write("foo", "new\n");

    const answer = await post("/api/commit", await request(name, { paths: [...paths] }));

    assert.equal(answer.status, 201, `${name}: ${answer.body.message}`);
    const committed = repo.git("ls-tree", "--name-only", "HEAD").split("\n").filter(Boolean);
    assert.deepEqual(committed, Object.keys(files).sort(), name);
    for (const [path, expected] of Object.entries(files)) {
      assert.equal(repo.git("show", `HEAD:${path}`), expected, name);
    }
    assert.equal(status(repo), left, name);
  }
});

test("a file removed from git and now ignored leaves the commit and stays on the disk", async () => {
  const repo = createRepo("now-ignored", { "a.txt": "a\n", "secret.env": "s\n" });
  repo.git("rm", "-q", "--cached", "secret.env");
  repo.write(".git/info/exclude", "secret.env\n");

  const answer = await post("/api/commit", await request("now-ignored", { paths: ["secret.env"] }));

  assert.equal(answer.status, 201);
  assert.equal(repo.git("ls-tree", "--name-only", "HEAD"), "a.txt\n");
  assert.equal(readFileSync(join(repo.path, "secret.env"), "utf8"), "s\n");
  assert.equal(status(repo), "");
});

test("names that could be taken for something else", { timeout: 60_000 }, async () => {
  const names = ["[id].tsx", ":(top)x", "*.ts", "-", "--output=x", "-a.txt", ".env.example", "two\nlines", "a\ttab", "a b/año"];
  const repo = createRepo("names", { "other.ts": "other\n", x: "x\n", i: "i\n" });
  repo.write("other.ts", "changed\n");
  repo.write("x", "changed\n");
  repo.write("i", "changed\n");
  names.forEach((name) => repo.write(name, `${name}\n`));

  await expectCommit("names", repo, { paths: names });

  for (const name of names) {
    assert.equal(repo.git("cat-file", "-p", `HEAD:${name}`), `${name}\n`);
  }
  assert.equal(repo.git("status", "--porcelain"), " M i\n M other.ts\n M x\n");
});

test("a commit in a linked worktree moves its branch only", { timeout: 30_000 }, async () => {
  const main = createRepo("tree-main");
  const path = join(root, "tree-side");
  main.git("worktree", "add", "-q", "-b", "side", path);
  const side = Object.assign(Object.create(TestRepo.prototype), { path }) as TestRepo;
  stageChange(side, "in the worktree\n");
  const mainHead = head(main);

  const { operation, hash, repo, snapshot, files, message } = await expectCommit("tree-side", side);

  assert.equal(head(main), mainHead);
  assert.equal(status(main), "");
  const again = await post("/api/commit", { repo, snapshot, files, message, operation });
  assert.deepEqual(again, { status: 201, body: { hash } });
  assert.equal(count(side), 2);
});

test("the version that git had and is replaced is logged, and never its content", async (t) => {
  const repo = createRepo("replaced", { "a.txt": "a\n", "b.txt": "b\n" });
  stageChange(repo, "SECRET-CONTENT\n");
  const oid = repo.git("rev-parse", ":a.txt").trimEnd();
  repo.write("a.txt", "newer\n");
  repo.write("b.txt", "same in git and on the disk\n");
  repo.git("add", "b.txt");
  const log = t.mock.method(console, "log", () => {});

  await expectCommit("replaced", repo, { paths: ["a.txt", "b.txt"] });

  const lines = log.mock.calls.map((call) => call.arguments.join(" "));
  assert.deepEqual(lines.filter((line) => line.startsWith("Replacing")), [
    `Replacing the staged version of "a.txt" in replaced: ${oid}`,
  ]);
  assert.ok(!lines.join("\n").includes("SECRET-CONTENT"));
  assert.equal(repo.git("cat-file", "-p", oid), "SECRET-CONTENT\n");
});

test("what can't be committed from the console is refused when chosen", { timeout: 60_000 }, async () => {
  const repo = createRepo("blocked", { "a.txt": "a\n", "old.txt": "1\n2\n3\n4\n5\n" });
  const marker = join(temp.path, "ran-filter");
  repo.write(".gitattributes", "*.lfs filter=defined\n*.big filter=undefined\n*.set filter\n");
  repo.git("config", "filter.defined.clean", `touch '${marker}'; cat`);
  repo.git("config", "filter.defined.required", "true");
  repo.write("a.lfs", "a\n");
  repo.write("b.big", "b\n");
  repo.write("c.set", "c\n");
  repo.write("lost.txt", "only in git\n");
  repo.git("add", "lost.txt");
  rmSync(join(repo.path, "lost.txt"));
  const nested = new TestRepo(join(repo.path, "nested"));
  nested.write("n.txt", "n\n");
  nested.commitAll();
  const added = new TestRepo(join(repo.path, "submodule"));
  added.write("n.txt", "n\n");
  added.commitAll();
  repo.git("add", "submodule");
  writeFileSync(Buffer.concat([Buffer.from(`${repo.path}/a`), Buffer.from([0xf1])]), "a\n");
  renameSync(join(repo.path, "old.txt"), join(repo.path, "moved.txt"));
  repo.git("add", "-N", "moved.txt");

  const reasons = {
    "a.lfs": "filtered-file",
    "b.big": "filtered-file",
    "c.set": "filtered-file",
    "lost.txt": "only-copy",
    "nested/": "not-supported",
    submodule: "not-supported",
    "a\ufffd": "not-supported",
    "moved.txt": "not-supported",
  };
  const files = await getFiles("blocked");
  for (const [path, code] of Object.entries(reasons)) {
    assert.equal(files.find((file) => file.path === path)?.blocked, code, path);
    await expectRejected("blocked", repo, code, { paths: [".gitattributes", path] });
  }
  assert.equal(existsSync(marker), false);
});

test("a filter that appears while committing stops it", async (t) => {
  t.mock.method(console, "error", () => {});
  const marker = join(temp.path, "ran-late-filter");
  const repo = createStaged("late-filter");
  before(t, "addToIndex", () => {
    repo.write(".git/info/attributes", "*.txt filter=late\n");
    repo.git("config", "filter.late.clean", `touch '${marker}'; cat`);
  });

  await expectRejected("late-filter", repo, "git-failed");
  assert.equal(existsSync(marker), false);
});

test("versions that are not of the list are refused", { timeout: 30_000 }, async () => {
  const repo = createStaged("versions");
  createStaged("versions-other");
  const other = await getVersions("versions-other", ["a.txt"]);
  const [version] = await getVersions("versions", ["a.txt"]);

  await expectRejected("versions", repo, "content-changed", { files: other });
  await expectRejected("versions", repo, "content-changed", { files: [version, "0".repeat(16)] });

  const many = Array.from({ length: 201 }, (_, i) => i.toString(16).padStart(16, "0"));
  const valid = await request("versions");
  for (const files of [undefined, null, "", version, [], [version, version], ["x"], [1], many]) {
    const answer = await post("/api/commit", { ...valid, files });
    assert.deepEqual(answer, { status: 400, body: { message: "files must be 1 to 200 different versions from /api/status" } });
  }
  assert.equal(count(repo), 1);
});

test("a change to a file that was not chosen doesn't stop the commit", async (t) => {
  const repo = createStaged("unchosen");
  before(t, "createCommit", () => {
    repo.write("b.txt", "changed meanwhile\n");
    repo.write("c.txt", "new meanwhile\n");
    repo.git("add", "b.txt", "c.txt");
  });
  const tree = expectedTree(repo);
  const parent = head(repo);

  const answer = await post("/api/commit", await request("unchosen"));

  assert.equal(answer.status, 201);
  assertCommit(repo, answer.body.hash, parent, tree, 2);
  assert.equal(status(repo), "M  b.txt\nA  c.txt\n");
});

test("a change to a chosen file stops the commit, before or during it", { timeout: 60_000 }, async (t) => {
  const early = createStaged("changed-before");
  const files = await getVersions("changed-before", ["a.txt"]);
  early.write("a.txt", "changed\n");
  await expectRejected("changed-before", early, "content-changed", { files });

  for (const [name, method] of [["changed-adding", "addToIndex"], ["changed-writing", "writeTree"]] as const) {
    const repo = createStaged(name);
    before(t, method, () => repo.write("a.txt", `changed by ${name}\n`));
    await expectRejected(name, repo, "content-changed");
    t.mock.restoreAll();
  }

  t.mock.method(console, "error", () => {});
  const gone = createStaged("gone-adding");
  before(t, "addToIndex", () => rmSync(join(gone.path, "a.txt")));
  await expectRejected("gone-adding", gone, "content-changed");
});

test("a lost answer: the commit is there, and asking again doesn't repeat it", { timeout: 30_000 }, async (t) => {
  const repo = createStaged("lost");
  const parent = head(repo);
  const tree = expectedTree(repo);
  const body = await request("lost");

  await sendAndLeave(body);
  await waitUntil(() => count(repo) === 2);
  const cancelled = await cancel("lost", body.operation);
  const hash = cancelled.body.hash as string;
  assert.equal(cancelled.status, 200);
  assertCommit(repo, hash, parent, tree, 2);
  assert.deepEqual(await post("/api/commit", body), { status: 201, body: { hash } });

  // As after a restart, which forgets what was cancelled
  const restarted = await startTestServer([root], undefined, { write: true });
  t.after(() => restarted.close());
  await restarted.get("/api/repos");
  assert.deepEqual(await restarted.post("/api/commit", body), { status: 201, body: { hash } });
  assert.deepEqual(await restarted.post("/api/commit/cancel", body), { status: 200, body: { hash } });
  assertCommit(repo, hash, parent, tree, 2);
  assert.equal(repo.git("status", "--porcelain"), " M b.txt\n");
});

test("a lost answer cancelled at once: whatever the answer, it is the truth", { timeout: 60_000 }, async () => {
  const repo = createStaged("lost-race");
  for (let i = 0; i < 6; i++) {
    stageChange(repo, `change ${i}\n`);
    const parent = head(repo);
    const tree = expectedTree(repo);
    const commits = count(repo);
    const body = await request("lost-race");
    const index = indexBytes(repo);

    await sendAndLeave(body);
    // Sometimes before the commit arrives, sometimes while it runs
    await sleep(i * 8);
    const { status, body: answer } = await cancel("lost-race", body.operation);
    assert.equal(status, 200);
    const again = await post("/api/commit", body);

    if (answer.hash === null) {
      assert.equal(again.status, 409);
      assert.equal(again.body.code, "cancelled");
      await sleep(200);
      assert.equal(count(repo), commits);
      assert.equal(head(repo), parent);
      assert.deepEqual(indexBytes(repo), index);
    } else {
      assert.deepEqual(again, { status: 201, body: { hash: answer.hash } });
      assertCommit(repo, answer.hash, parent, tree, commits + 1);
    }
    assertNoTemporaryFolder();
  }
});

test("a cancel while the branch is being moved waits, and gets the hash", { timeout: 30_000 }, async (t) => {
  const repo = createStaged("held-move");
  const parent = head(repo);
  const tree = expectedTree(repo);
  const body = await request("held-move");
  const { reached, release } = hold(t, "moveBranch");

  await sendAndLeave(body);
  await reached;
  let isAnswered = false;
  const cancelled = cancel("held-move", body.operation).finally(() => (isAnswered = true));
  await sleep(200);
  assert.equal(isAnswered, false);
  assert.equal(count(repo), 1);
  release();

  const { status, body: answer } = await cancelled;
  assert.equal(status, 200);
  assertCommit(repo, answer.hash, parent, tree, 2);
  assert.deepEqual(await post("/api/commit", body), { status: 201, body: { hash: answer.hash } });
  assert.equal(count(repo), 2);
});

test("a cancel while the index is being written is too late", { timeout: 30_000 }, async (t) => {
  const repo = createStaged("held-index");
  const parent = head(repo);
  const tree = expectedTree(repo);
  const body = await request("held-index");
  const { reached, release } = hold(t, "writeIndex");

  const committing = post("/api/commit", body);
  await reached;
  const cancelled = cancel("held-index", body.operation);
  await sleep(100);
  release();

  const { body: answer } = await committing;
  assert.deepEqual(await cancelled, { status: 200, body: { hash: answer.hash } });
  assertCommit(repo, answer.hash, parent, tree, 2);
});

for (const method of ["writeTree", "createCommit"] as const) {
  test(`a cancel before ${method} ends means no commit`, { timeout: 30_000 }, async (t) => {
    const repo = createStaged(`held-${method}`);
    const body = await request(`held-${method}`);
    const index = indexBytes(repo);
    const parent = head(repo);
    const { reached, release } = hold(t, method);

    const committing = post("/api/commit", body);
    await reached;
    const cancelled = cancel(`held-${method}`, body.operation);
    await sleep(100);
    release();

    const answer = await committing;
    assert.equal(answer.status, 409);
    assert.equal(answer.body.code, "cancelled");
    assert.deepEqual(await cancelled, { status: 200, body: { hash: null } });
    assert.equal((await post("/api/commit", body)).body.code, "cancelled");
    assert.equal(count(repo), 1);
    assert.equal(head(repo), parent);
    assert.deepEqual(indexBytes(repo), index);
    assertNoTemporaryFolder();
  });
}

test("a cancel that arrives before the commit stops it", async () => {
  const repo = createStaged("early");
  const body = await request("early");
  const index = indexBytes(repo);

  assert.deepEqual(await cancel("early", body.operation), { status: 200, body: { hash: null } });
  const { status, body: answer } = await post("/api/commit", body);

  assert.equal(status, 409);
  assert.equal(answer.code, "cancelled");
  assert.equal(count(repo), 1);
  assert.deepEqual(indexBytes(repo), index);
  assertNoTemporaryFolder();
});

test("two commits at once of the same changes make one", { timeout: 30_000 }, async () => {
  const repo = createStaged("twice");
  const parent = head(repo);
  const tree = expectedTree(repo);
  const first = await request("twice");

  const answers = await Promise.all([post("/api/commit", first), post("/api/commit", { ...first, operation: newOperation() })]);

  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 409]);
  assert.equal(answers.find(({ status }) => status === 409)?.body.code, "content-changed");
  assertCommit(repo, answers.find(({ status }) => status === 201)?.body.hash, parent, tree, 2);

  stageChange(repo, "again\n");
  const second = await request("twice");
  const secondParent = head(repo);
  const secondTree = expectedTree(repo);
  const same = await Promise.all([post("/api/commit", second), post("/api/commit", second)]);
  assert.deepEqual(same.map(({ status }) => status), [201, 201]);
  assert.equal(same[0]?.body.hash, same[1]?.body.hash);
  assertCommit(repo, same[0]?.body.hash, secondParent, secondTree, 3);
});

test("changes since the status was seen are refused", { timeout: 30_000 }, async () => {
  const branch = createStaged("other-branch");
  const branchSnapshot = await getSnapshot("other-branch");
  branch.git("checkout", "-q", "-b", "same-commit");
  await expectRejected("other-branch", branch, "content-changed", { snapshot: branchSnapshot });

  const moved = createStaged("moved-head");
  const movedSnapshot = await getSnapshot("moved-head");
  moved.write("c.txt", "c\n");
  moved.git("add", "c.txt");
  moved.git("commit", "-qm", "On the PC", "--", "c.txt");
  await expectRejected("moved-head", moved, "content-changed", { snapshot: movedSnapshot });

  // The preview checks the same
  const preview = await get("/api/commit", { repo: await getId("moved-head"), snapshot: movedSnapshot });
  assert.equal(preview.status, 409);
  assert.equal(preview.body.code, "content-changed");
});

test("a branch switched on the PC while committing", { timeout: 30_000 }, async (t) => {
  const early = createStaged("switch-early");
  early.git("branch", "side");
  before(t, "createCommit", () => early.git("symbolic-ref", "HEAD", "refs/heads/side"));
  const main = early.git("rev-parse", "main");
  const index = indexBytes(early);
  const { status: code, body } = await post("/api/commit", await request("switch-early"));
  assert.equal(code, 409);
  assert.equal(body.code, "content-changed");
  assert.deepEqual(indexBytes(early), index);
  assert.equal(early.git("rev-parse", "main"), main);
  assert.equal(early.git("rev-parse", "side"), main);
  t.mock.restoreAll();

  // After the last look at HEAD: the commit lands on the branch that was seen
  const late = createStaged("switch-late");
  late.git("branch", "side");
  const base = head(late);
  const tree = expectedTree(late);
  before(t, "moveBranch", () => late.git("symbolic-ref", "HEAD", "refs/heads/side"));
  const request_ = await request("switch-late");
  const answer = await post("/api/commit", request_);
  assert.equal(answer.status, 201);
  t.mock.restoreAll();

  assert.equal(late.git("rev-parse", "main^{tree}").trimEnd(), tree);
  assert.equal(late.git("rev-parse", "main~1").trimEnd(), base);
  assert.equal(late.git("rev-parse", "side").trimEnd(), base);
  const hash = late.git("rev-parse", "--short", "main").trimEnd();
  assert.equal(answer.body.hash, hash);
  // HEAD's reflog doesn't have it, but it is still found
  assert.ok(!late.git("reflog", "show", "HEAD").includes(request_.operation));
  assert.deepEqual(await post("/api/commit", request_), { status: 201, body: { hash } });
  assert.deepEqual(await cancel("switch-late", request_.operation), { status: 200, body: { hash } });
  // Also with a HEAD that has no commits yet
  late.git("symbolic-ref", "HEAD", "refs/heads/unborn");
  assert.deepEqual(await cancel("switch-late", request_.operation), { status: 200, body: { hash } });
  assert.equal(count(late, "main"), 2);
});

test("nothing is found in a repo without commits", async () => {
  createRepo("blank", {});

  assert.deepEqual(await cancel("blank", newOperation()), { status: 200, body: { hash: null } });
});

test("if the branch can't be moved, what happened is checked", { timeout: 60_000 }, async (t) => {
  t.mock.method(console, "error", () => {});
  // The commit is not made, and what was chosen is only added to git
  async function expectOnlyAdded(name: string, repo: TestRepo, code: string): Promise<string> {
    repo.write("a.txt", "on the disk\n");
    repo.write("new.txt", "new\n");
    const body = await request(name, { paths: ["a.txt", "new.txt"] });
    const unchosen = indexEntries(repo).get("b.txt");
    const commits = count(repo);
    const { status: httpStatus, body: answer } = await post("/api/commit", body);
    assert.equal(httpStatus, 409);
    assert.equal(answer.code, code, answer.message);
    assert.equal(count(repo), commits);
    assert.equal(repo.git("show", ":a.txt"), "on the disk\n");
    assert.equal(repo.git("show", ":new.txt"), "new\n");
    assert.equal(indexEntries(repo).get("b.txt"), unchosen);
    assert.equal(readFileSync(join(repo.path, "a.txt"), "utf8"), "on the disk\n");
    assert.equal(readFileSync(join(repo.path, "new.txt"), "utf8"), "new\n");
    assert.equal(readFileSync(join(repo.path, "b.txt"), "utf8"), "not staged\n");
    return answer.message;
  }

  const moved = createStaged("move-moved");
  before(t, "moveBranch", () => moved.git("commit", "-q", "--allow-empty", "--only", "-m", "On the PC"));
  const { body } = await post("/api/commit", await request("move-moved"));
  assert.equal(body.code, "content-changed");
  assert.equal(moved.git("log", "-1", "--format=%s"), "On the PC\n");
  assert.equal(count(moved), 2);
  t.mock.restoreAll();
  t.mock.method(console, "error", () => {});

  for (const lock of [".git/refs/heads/main.lock", ".git/HEAD.lock"]) {
    const name = `move-${lock.includes("HEAD") ? "head" : "ref"}-lock`;
    const repo = createStaged(name);
    before(t, "moveBranch", () => repo.write(lock, ""));
    assert.match(await expectOnlyAdded(name, repo, "repo-busy"), /check the \.lock files in \.git on the PC$/);
    assert.ok(existsSync(join(repo.path, lock)));
    t.mock.restoreAll();
    t.mock.method(console, "error", () => {});
  }

  const failed = createStaged("move-failed");
  t.mock.method(server.writeClient, "moveBranch", async () => {
    throw new Error("broken");
  });
  await expectOnlyAdded("move-failed", failed, "git-failed");
  t.mock.restoreAll();

  // It failed after moving it
  const done = createStaged("move-done");
  const move = server.writeClient.moveBranch.bind(server.writeClient);
  t.mock.method(server.writeClient, "moveBranch", async (...args: Parameters<typeof move>) => {
    await move(...args);
    throw new Error("broken");
  });
  await expectCommit("move-done", done);
});

test("if the index can't be written, there is no commit", { timeout: 30_000 }, async (t) => {
  t.mock.method(console, "error", () => {});

  const locked = createStaged("index-lock");
  before(t, "writeIndex", () => locked.write(".git/index.lock", "other"));
  await expectRejected("index-lock", locked, "repo-busy");
  assert.equal(readFileSync(join(locked.path, ".git/index.lock"), "utf8"), "other");
  t.mock.restoreAll();
  t.mock.method(console, "error", () => {});

  const broken = createStaged("index-fails");
  t.mock.method(server.writeClient, "writeIndex", async () => {
    throw new Error("broken");
  });
  await expectRejected("index-fails", broken, "git-failed");
});

function writeHook(repo: TestRepo, path: string, marker: string): void {
  repo.write(path, `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(join(repo.path, path), 0o755);
}

test("repos with commit hooks are not committed, and no hook runs", { timeout: 60_000 }, async () => {
  const marker = join(temp.path, "ran-commit-hook");
  const events = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction"];
  for (const event of events) {
    const name = `hook-${event}`;
    const repo = createStaged(name);
    writeHook(repo, `.git/hooks/${event}`, marker);
    assert.match(await expectRejected(name, repo, "has-hooks"), new RegExp(event));
    const preview = await get("/api/commit", { repo: await getId(name), snapshot: await getSnapshot(name) });
    assert.equal(preview.body.code, "has-hooks");
  }

  const inConfig = createStaged("hook-in-config");
  inConfig.git("config", "hook.mine.command", `touch '${marker}'`);
  inConfig.git("config", "hook.mine.event", "pre-commit");
  await expectRejected("hook-in-config", inConfig, "has-hooks");

  const inPath = createStaged("hook-in-path");
  writeHook(inPath, "myhooks/pre-commit", marker);
  inPath.git("config", "core.hooksPath", "myhooks");
  await expectRejected("hook-in-path", inPath, "has-hooks");

  // Staged on the PC before the hook was set. write-tree would run it.
  const onIndex = createStaged("hook-on-index");
  onIndex.git("config", "hook.mine.command", `touch '${marker}'`);
  onIndex.git("config", "hook.mine.event", "post-index-change");
  assert.match(await expectRejected("hook-on-index", onIndex, "has-hooks"), /post-index-change/);
  const snapshot = await getSnapshot("hook-on-index");
  const preview = await get("/api/commit", { repo: await getId("hook-on-index"), snapshot });
  assert.equal(preview.body.code, "has-hooks");

  assert.equal(existsSync(marker), false);
});

test("hooks that can't be listed count as unsupported", async (t) => {
  const repo = createRepo("unlisted");
  t.mock.method(console, "error", () => {});

  await assert.rejects(server.writeClient.findHooks(repo.path, ["--not-a-hook"]), { code: "not-supported" });
});

// Two names that are not UTF-8 and are decoded the same
function writeLatin1(repo: TestRepo, byte: number): void {
  writeFileSync(Buffer.concat([Buffer.from(`${repo.path}/a`), Buffer.from([byte])]), `${byte}\n`);
}

test("two added files whose names look the same are not committed", { timeout: 30_000 }, async () => {
  const repo = createRepo("same-names");
  writeLatin1(repo, 0xf1);
  writeLatin1(repo, 0xf2);
  repo.git("add", "-A");

  const files = [(await getFiles("same-names"))[0]!.version];
  const message = await expectRejected("same-names", repo, "not-supported", { files });
  assert.equal(message, "Two files have names that can't be told apart here. Commit on the PC");
  const snapshot = await getSnapshot("same-names");
  const preview = await get("/api/commit", { repo: await getId("same-names"), snapshot });
  assert.equal(preview.body.code, "not-supported");
});

// Stands for gpg: git only needs the signature and the line that says it was made
function createSigningRepo(name: string, script: string): TestRepo {
  const repo = createStaged(name);
  const program = join(temp.path, `gpg-${name}`);
  writeFileSync(program, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  repo.git("config", "gpg.program", program);
  repo.git("config", "commit.gpgsign", "true");
  return repo;
}

const SIGN = `cat >/dev/null
printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' '' 'fake' '-----END PGP SIGNATURE-----'
printf '[GNUPG:] SIG_CREATED D\\n' >&2`;

test("commits are signed when the repo asks for it, or not made", { timeout: 60_000 }, async (t) => {
  t.mock.method(console, "error", () => {});

  const signed = createSigningRepo("signed", SIGN);
  await expectCommit("signed", signed, { message: "Signed" });
  assert.match(signed.git("cat-file", "commit", "HEAD"), /^gpgsig -----BEGIN PGP SIGNATURE-----$/m);

  const failing = createSigningRepo("sign-fails", "exit 1");
  await expectRejected("sign-fails", failing, "signing-failed");

  const hanging = createSigningRepo("sign-hangs", "sleep 60");
  const slow = await startTestServer([root], new GitRunner(10_000, 1_000), { write: true });
  t.after(() => slow.close());
  await slow.get("/api/repos");
  const commit = await request("sign-hangs");
  const index = indexBytes(hanging);
  const { status, body } = await slow.post("/api/commit", commit);
  assert.equal(status, 409);
  assert.equal(body.code, "signing-failed");
  assert.equal(count(hanging), 1);
  assert.deepEqual(indexBytes(hanging), index);
  assertNoTemporaryFolder();
});

test("a cancel while signing is not a signing failure", { timeout: 30_000 }, async () => {
  const marker = join(temp.path, "signing");
  const repo = createSigningRepo("sign-cancel", `touch '${marker}'\nsleep 60`);
  const body = await request("sign-cancel");
  const index = indexBytes(repo);

  const committing = post("/api/commit", body);
  await waitUntil(() => existsSync(marker));
  const cancelled = cancel("sign-cancel", body.operation);

  assert.equal((await committing).body.code, "cancelled");
  assert.deepEqual(await cancelled, { status: 200, body: { hash: null } });
  assert.equal(count(repo), 1);
  assert.deepEqual(indexBytes(repo), index);
  assertNoTemporaryFolder();
});

// Signs when the file appears, so that the PC can do something meanwhile
function createWaitingRepo(name: string) {
  const started = join(temp.path, `signing-${name}`);
  const release = join(temp.path, `release-${name}`);
  const repo = createSigningRepo(name, `touch '${started}'\nwhile [ ! -e '${release}' ]; do sleep 0.05; done\n${SIGN}`);
  return { repo, started, release };
}

test("what the PC does while the commit is signed is checked again", { timeout: 60_000 }, async () => {
  const changes: [string, string, (repo: TestRepo) => void][] = [
    ["sign-stage", "content-changed", (repo) => {
      repo.write("a.txt", "another version\n");
      repo.git("add", "a.txt");
      repo.write("a.txt", "staged\n");
    }],
    ["sign-in-way", "not-supported", (repo) => {
      const blob = repo.git("rev-parse", "HEAD:b.txt").trimEnd();
      repo.git("update-index", "--add", "--cacheinfo", `100644,${blob},new/inside`);
    }],
    ["sign-commit", "content-changed", (repo) => repo.git("-c", "commit.gpgsign=false", "commit", "-qm", "On the PC", "--only", "b.txt")],
    ["sign-merge", "in-progress", (repo) => repo.write(".git/MERGE_HEAD", repo.git("rev-parse", "HEAD"))],
    ["sign-edit", "content-changed", (repo) => repo.write("a.txt", "edited while signing\n")],
  ];
  for (const [name, code, change] of changes) {
    const { repo, started, release } = createWaitingRepo(name);
    repo.write("new", "file\n");
    const body = await request(name, { paths: ["a.txt", "new"] });
    const committing = post("/api/commit", body);
    await waitUntil(() => existsSync(started));
    change(repo);
    const index = indexBytes(repo);
    const before = refs(repo);
    writeFileSync(release, "");

    const { status: httpStatus, body: answer } = await committing;
    assert.equal(httpStatus, 409, name);
    assert.equal(answer.code, code, `${name}: ${answer.message}`);
    assert.deepEqual(indexBytes(repo), index, name);
    assert.equal(refs(repo), before, name);
    assertNoTemporaryFolder();
  }
});

test("a commit object that can't be created without signing is a git failure", async (t) => {
  t.mock.method(console, "error", () => {});
  const repo = createStaged("object-fails");
  t.mock.method(server.writeClient, "createCommit", async () => {
    throw new Error("broken");
  });

  await expectRejected("object-fails", repo, "git-failed");
});

test("states of the repo that don't allow a commit", { timeout: 60_000 }, async () => {
  for (const key of ["user.name", "user.email"]) {
    const name = `no-${key}`;
    const repo = createStaged(name);
    repo.git("config", "--unset", key);
    await expectRejected(name, repo, "missing-identity");
  }

  const detached = createStaged("commit-detached");
  detached.git("checkout", "-q", "--detach");
  await expectRejected("commit-detached", detached, "detached-head");

  for (const [kind, ...flags] of [["--no-commit", "--no-ff"], ["--squash"]] as const) {
    const name = `commit${kind}`;
    const repo = createRepo(name);
    repo.git("checkout", "-q", "-b", "other");
    repo.write("a.txt", "other\n");
    repo.commitAll();
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", kind!, ...flags, "other");
    await expectRejected(name, repo, "in-progress");
  }

  const conflict = createRepo("commit-conflict");
  conflict.write("a.txt", "stashed\n");
  conflict.git("stash", "-q");
  conflict.write("a.txt", "committed\n");
  conflict.commitAll();
  assert.throws(() => conflict.git("stash", "pop"));
  await expectRejected("commit-conflict", conflict, "conflicts");

  const locked = createStaged("commit-locked");
  locked.write(".git/index.lock", "other");
  assert.match(await expectRejected("commit-locked", locked, "repo-busy"), /check \.git\/index\.lock on the PC$/);
  assert.equal(readFileSync(join(locked.path, ".git/index.lock"), "utf8"), "other");

  // Added to git, but the file on the disk is the one of the last commit
  const nothing = createStaged("nothing");
  nothing.write("a.txt", "a\n");
  assert.equal(
    await expectRejected("nothing", nothing, "nothing-to-commit"),
    "The checked files have no changes to commit",
  );
});

test("a cut status is not committed", async (t) => {
  const repo = createStaged("commit-cut");
  const snapshot = await getSnapshot("commit-cut");
  const getStatus = server.gitClient.getStatus.bind(server.gitClient);
  t.mock.method(server.gitClient, "getStatus", async (...args: Parameters<typeof getStatus>) => ({
    ...await getStatus(...args),
    truncated: true,
  }));

  const files = ["0".repeat(16)];
  await expectRejected("commit-cut", repo, "too-many-files", { snapshot, files });
});

test("messages are stored as they are written", { timeout: 30_000 }, async () => {
  const marker = join(temp.path, "ran-message");
  const message = `Añadir ñ y €\n\n# not a comment\n-m "double" 'single'\n$(touch ${marker}) \`touch ${marker}\`\n--amend`;
  const repo = createStaged("messages");

  await expectCommit("messages", repo, { message });

  const commit = repo.git("cat-file", "commit", "HEAD");
  assert.equal(commit.slice(commit.indexOf("\n\n") + 2), `${message}\n`);
  assert.equal(existsSync(marker), false);
  stageChange(repo, "longest\n");
  await expectCommit("messages", repo, { message: "x".repeat(4096) });
});

test("invalid commit requests", { timeout: 30_000 }, async () => {
  const repo = createStaged("invalid");
  const valid = await request("invalid");
  const index = indexBytes(repo);

  const messages = ["x".repeat(4097), "é".repeat(2049), "", "  \n\n ", "a\rb", "a\tb", "a\0b", "a\u007fb", "a\u0085b", 1, null];
  for (const message of messages) {
    assert.equal((await post("/api/commit", { ...valid, message })).status, 400, JSON.stringify(message).slice(0, 20));
  }
  for (const field of ["repo", "snapshot", "operation", "message"]) {
    assert.equal((await post("/api/commit", { ...valid, [field]: undefined })).status, 400, field);
  }
  for (const value of ["", "0".repeat(31), "0".repeat(33), "A".repeat(32), [valid.operation]]) {
    assert.equal((await post("/api/commit", { ...valid, operation: value })).status, 400);
    assert.equal((await post("/api/commit", { ...valid, snapshot: value })).status, 400);
    assert.equal((await post("/api/commit/cancel", { ...valid, operation: value })).status, 400);
  }
  assert.equal((await get("/api/commit", { repo: valid.repo })).status, 400);
  assert.equal((await get("/api/commit", { repo: "x", snapshot: valid.snapshot })).status, 400);
  assert.equal((await post("/api/commit", { ...valid, repo: "0123456789ab" })).status, 404);
  assert.equal(count(repo), 1);
  assert.deepEqual(indexBytes(repo), index);
  assertNoTemporaryFolder();
});

test("the key and the message are never logged", { timeout: 30_000 }, async (t) => {
  const logs = (["log", "warn", "error"] as const).map((name) => t.mock.method(console, name, () => {}));
  const failing = createSigningRepo("quiet-fails", "exit 1");
  const failed = await post("/api/commit", await request("quiet-fails", { message: "SECRET-MESSAGE" }));
  assert.equal(failed.body.code, "signing-failed");
  const repo = createStaged("quiet");
  const done = await expectCommit("quiet", repo, { message: "SECRET-MESSAGE" });

  const lines = logs.flatMap((log) => log.mock.calls.map((call) => call.arguments.join(" ")));
  assert.ok(lines.includes(`Commit ${done.hash} in quiet from 3ds`));
  assert.ok(!lines.join("\n").includes("SECRET-MESSAGE"));
  assert.ok(!lines.join("\n").includes(server.key));
  assert.ok(!JSON.stringify([failed, done.hash]).includes(temp.path));
  assert.equal(count(failing), 1);
});

test("the cancel answers when the server is busy", { timeout: 30_000 }, async () => {
  createStaged("busy");
  createStaged("free");
  const id = await getId("busy");
  const snapshot = await getSnapshot("busy");
  let release = () => {};
  const task = server.writeQueue.run(id, () => new Promise<void>((done) => (release = done)));
  const waiting = [1, 2, 3, 4].map(() => get("/api/commit", { repo: id, snapshot }));
  await sleep(300);

  assert.equal((await get("/api/commit", { repo: id, snapshot })).status, 503);
  assert.deepEqual(await cancel("free", newOperation()), { status: 200, body: { hash: null } });

  release();
  await task;
  assert.deepEqual((await Promise.all(waiting)).map(({ status }) => status), [200, 200, 200, 200]);
});

test("a device that can only read can't commit", async (t) => {
  const repo = createStaged("commit-forbidden");
  const body = await request("commit-forbidden");
  const reader = await startTestServer([root]);
  t.after(() => reader.close());

  const answers = [
    await reader.get("/api/commit", { repo: body.repo, snapshot: body.snapshot }),
    await reader.post("/api/commit", body),
    await reader.post("/api/commit/cancel", body),
  ];

  for (const { status, body } of answers) {
    assert.equal(status, 403);
    assert.equal(body.code, "read-only");
  }
  assert.equal(count(repo), 1);
  // The refused cancel didn't cancel anything
  assert.equal((await post("/api/commit", body)).status, 201);
});

test("a slow git is a 504, and nothing is left", { timeout: 30_000 }, async (t) => {
  const repo = createRepo("slow");
  // Takes git much longer than the timeout of the writes
  repo.write("big.bin", randomBytes(30_000_000));
  const slow = await startTestServer([root], new GitRunner(10_000, 50), { write: true });
  t.after(() => slow.close());
  await slow.get("/api/repos");
  const body = await request("slow", { paths: ["big.bin"] });
  const index = indexBytes(repo);

  assert.deepEqual(await slow.post("/api/commit", body), {
    status: 504,
    body: { message: "Git took too long to answer" },
  });
  assert.deepEqual(indexBytes(repo), index);
  assert.equal(count(repo), 1);
  assertNoTemporaryFolder();
});

test("the status waits for the writes, and a failed one doesn't stop the next", { timeout: 20_000 }, async () => {
  createRepo("queue");
  const id = await getId("queue");
  let finish = () => {};
  const task = server.writeQueue.run(id, () => new Promise<void>((done) => (finish = done)));
  let isAnswered = false;
  const answered = server.repoService.getStatus(id).then(() => (isAnswered = true));
  await sleep(200);
  assert.equal(isAnswered, false);
  finish();
  await task;
  await answered;

  await assert.rejects(server.writeQueue.run(id, () => Promise.reject(new Error("failed"))), /failed/);
  assert.equal(await server.writeQueue.run(id, async () => "next"), "next");
});

test("there are no routes to change what git has", async () => {
  for (const path of ["/api/stage", "/api/unstage"]) {
    assert.equal((await post(path, {})).status, 404);
  }
});
