import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
after(() => temp.remove());

// A server with one repo that has a change to commit, and its history
async function start(t: TestContext, name: string, history = join(temp.path, `${name}.jsonl`)) {
  const root = join(temp.path, name);
  mkdirSync(root);
  const repo = new TestRepo(join(root, "app"));
  repo.write("a.txt", "a\n");
  repo.commitAll();
  repo.write("a.txt", "changed\n");

  const repository = new DeviceCommitFileRepository(history);
  const server = await startTestServer([root], undefined, { write: true, onCommit: (commit) => repository.add(commit) });
  t.after(() => server.close());

  async function request(message = "Message") {
    const [found] = (await server.get("/api/repos")).body.repos;
    const { body } = await server.get("/api/status", { repo: found.id });
    return {
      repo: found.id as string,
      snapshot: body.snapshot as string,
      files: [body.files[0].version as string],
      message,
      operation: randomBytes(16).toString("hex"),
    };
  }

  const commit = (body: unknown) => server.post("/api/commit", body);
  const head = () => repo.git("rev-parse", "HEAD").trim();
  const recorded = () => repository.findLast(10);

  return { ...server, git: repo, request, commit, head, history: recorded };
}

test("a commit is recorded once, also when it is sent again", async (t) => {
  const server = await start(t, "once");
  const before = Date.now();
  const body = await server.request("\n\nfeat(app): The Title\n\nThe rest");

  assert.equal((await server.commit(body)).status, 201);
  assert.equal((await server.commit(body)).status, 201);

  const [entry, ...others] = server.history();
  assert.deepEqual(others, []);
  const { date, ...rest } = entry!;
  assert.deepEqual(rest, {
    device: "3ds", repo: "app", branch: "main", hash: server.head(), title: "feat(app): The Title",
  });
  assert.equal(new Date(date).toISOString(), date);
  assert.ok(Date.parse(date) >= before && Date.parse(date) <= Date.now());
});

test("a long title is cut at 200 code points", async (t) => {
  const server = await start(t, "long");

  assert.equal((await server.commit(await server.request("😀".repeat(201)))).status, 201);

  assert.equal(server.history()[0]?.title, "😀".repeat(200));
});

test("a commit that exists is recorded, even if the answer then fails", async (t) => {
  const server = await start(t, "no-short-hash");
  t.mock.method(console, "error", () => {});
  const { mock } = t.mock.method(server.writeClient, "getShortHash");
  mock.mockImplementationOnce(() => Promise.reject(new Error("no hash")));
  const body = await server.request();

  assert.equal((await server.commit(body)).status, 500);
  assert.equal(server.history().length, 1);

  assert.equal((await server.commit(body)).status, 201);
  assert.equal(server.history().length, 1);
});

test("a branch that moved is recorded even if git then fails, and one that did not is not", async (t) => {
  const server = await start(t, "move");
  t.mock.method(console, "error", () => {});
  const move = server.writeClient.moveBranch.bind(server.writeClient);
  const { mock } = t.mock.method(server.writeClient, "moveBranch");

  mock.mockImplementation(() => Promise.reject(new Error("not moved")));
  assert.equal((await server.commit(await server.request())).body.code, "git-failed");
  assert.deepEqual(server.history(), []);

  mock.mockImplementation(async (...args) => {
    await move(...args);
    throw new Error("moved");
  });
  assert.equal((await server.commit(await server.request())).status, 201);
  assert.deepEqual(server.history().map((entry) => entry.hash), [server.head()]);
});

test("a refused commit is not recorded", async (t) => {
  const server = await start(t, "refused");
  const body = await server.request();
  server.git.write("a.txt", "changed again\n");

  assert.equal((await server.commit(body)).status, 409);

  assert.deepEqual(server.history(), []);
});

test("a commit is still made when the history can't be written", async (t) => {
  // A file where the folder should be
  const blocker = join(temp.path, "blocker");
  writeFileSync(blocker, "");
  const server = await start(t, "unwritable", join(blocker, "commits.jsonl"));
  const { mock } = t.mock.method(console, "error", () => {});

  const { status, body } = await server.commit(await server.request());

  assert.equal(status, 201);
  assert.deepEqual(Object.keys(body), ["hash"]);
  assert.ok(server.head().startsWith(body.hash));
  assert.equal(mock.callCount(), 1);
  assert.match(String(mock.calls[0]?.arguments[0]), /Can't add the commit to the history/);
});
