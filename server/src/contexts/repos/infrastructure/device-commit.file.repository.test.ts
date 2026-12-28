import assert from "node:assert/strict";
import {
  appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";
import { DeviceCommitFileRepository } from "#contexts/repos/infrastructure/device-commit.file.repository.js";

const dir = mkdtempSync(join(tmpdir(), "gitaway-history-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function commit(title: string): DeviceCommit {
  return { date: "2026-01-02T03:04:05.000Z", device: "3ds", repo: "app", branch: "main", hash: "a".repeat(40), title };
}

const mode = (path: string) => statSync(path).mode & 0o777;
const titles = (commits: DeviceCommit[]) => commits.map((entry) => entry.title);

test("the newest commits come first, in a file that only its owner can read", () => {
  const folder = join(dir, "created", "nested");
  const path = join(folder, "commits.jsonl");
  const repository = new DeviceCommitFileRepository(path);
  assert.deepEqual(repository.findLast(10), []);

  repository.add(commit("first"));
  repository.add(commit("second"));

  assert.deepEqual(repository.findLast(10), [commit("second"), commit("first")]);
  assert.deepEqual(titles(repository.findLast(1)), ["second"]);
  assert.deepEqual(repository.findLast(0), []);
  assert.equal(mode(path), 0o600);
  assert.equal(mode(folder), 0o700);
});

test("the mode of a folder that already existed is left alone", () => {
  const folder = join(dir, "existing");
  mkdirSync(folder);
  chmodSync(folder, 0o755);
  const path = join(folder, "commits.jsonl");
  writeFileSync(path, "");
  chmodSync(path, 0o644);

  new DeviceCommitFileRepository(path).add(commit("first"));

  assert.equal(mode(folder), 0o755);
  assert.equal(mode(path), 0o600);
});

test("broken lines are ignored, also one that was left half written", () => {
  const path = join(dir, "broken.jsonl");
  const repository = new DeviceCommitFileRepository(path);
  repository.add(commit("first"));
  appendFileSync(path, 'not JSON\nnull\n[]\n{"title":"no other fields"}\n');
  repository.add(commit("second"));
  appendFileSync(path, '{"date":"2026');

  repository.add(commit("third"));

  assert.deepEqual(titles(repository.findLast(10)), ["third", "second", "first"]);
});

test("past 600 lines the file is cut to the newest 500", () => {
  const folder = join(dir, "cut");
  const path = join(folder, "commits.jsonl");
  const repository = new DeviceCommitFileRepository(path);
  const lines = () => readFileSync(path, "utf8").trimEnd().split("\n").length;

  for (let i = 1; i <= 600; i++) {
    repository.add(commit(String(i)));
  }
  assert.equal(lines(), 600);
  repository.add(commit("601"));

  assert.equal(lines(), 500);
  const kept = titles(repository.findLast(1000));
  assert.deepEqual([kept[0], kept.at(-1)], ["601", "102"]);
  assert.equal(mode(path), 0o600);
  assert.deepEqual(readdirSync(folder), ["commits.jsonl"]);
});
