import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

// What a server that is stopping answers. The console takes a 503 as "not committed".

const temp = createTempDir();
after(() => temp.remove());

test("a commit that was made is not refused while stopping", { timeout: 20_000 }, async (t) => {
  const repo = new TestRepo(join(temp.path, "root", "app"));
  repo.write("a.txt", "a\n");
  repo.commitAll();
  repo.write("a.txt", "changed\n");
  const server = await startTestServer([join(temp.path, "root")], undefined, { write: true });
  t.after(server.close);
  const id: string = (await server.get("/api/repos")).body.repos[0].id;
  const { snapshot, files } = (await server.get("/api/status", { repo: id })).body;
  const body = {
    repo: id, snapshot, files: [files[0].version], message: "Once", operation: randomBytes(16).toString("hex"),
  };
  const made = await server.post("/api/commit", body);
  assert.equal(made.status, 201);

  await server.repoWriteService.close();

  // As when the answer was lost
  assert.deepEqual(await server.post("/api/commit", body), made);
  assert.deepEqual(await server.post("/api/commit/cancel", { repo: id, operation: body.operation }), {
    status: 200, body: made.body,
  });
  const refused = await server.post("/api/commit", { ...body, operation: randomBytes(16).toString("hex") });
  assert.deepEqual([refused.status, refused.body.code], [503, "stopping"]);
  const preview = await server.get("/api/commit", { repo: id, snapshot });
  assert.deepEqual([preview.status, preview.body.code], [503, "stopping"]);
  assert.equal(repo.git("rev-list", "--count", "HEAD").trimEnd(), "2");
});
