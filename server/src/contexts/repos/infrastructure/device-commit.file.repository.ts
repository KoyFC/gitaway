import { appendFileSync, chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";
import type { DeviceCommitRepository } from "#contexts/repos/infrastructure/device-commit.repository.contract.js";
import { readConfigText } from "#utils/config.js";

// The file is only cut when it passes the limit, so that not every commit rewrites it
const MAX_LINES = 600;
const KEPT_LINES = 500;
const FIELDS = ["date", "device", "repo", "branch", "hash", "title"] as const;

// One JSON object per line. Everything is synchronous, as two repos can commit at the
// same time and a line added while the file is being cut would be lost.
export class DeviceCommitFileRepository implements DeviceCommitRepository {
  constructor(private path: string) {}

  add(commit: DeviceCommit): void {
    // Only a folder that is created here gets this mode
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const text = readConfigText(this.path) ?? "";
    // A line that was left half written would swallow the new one
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    const line = `${separator}${JSON.stringify(commit)}\n`;
    appendFileSync(this.path, line, { mode: 0o600 });
    // The mode above only applies to new files, and the umask can change it
    chmodSync(this.path, 0o600);

    const all = text + line;
    if (all.split("\n").filter((entry) => entry !== "").length > MAX_LINES) {
      this.rewrite(parseCommits(all).slice(-KEPT_LINES));
    }
  }

  findLast(count: number): DeviceCommit[] {
    return parseCommits(readConfigText(this.path) ?? "").reverse().slice(0, count);
  }

  private rewrite(commits: DeviceCommit[]): void {
    // Renamed at the end, so that a failure never leaves half a file
    const temporary = `${this.path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, commits.map((commit) => `${JSON.stringify(commit)}\n`).join(""), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }
}

// In the order of the file. Lines that are not a commit are left out.
function parseCommits(text: string): DeviceCommit[] {
  return text.split("\n").flatMap((line) => {
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      return [];
    }
    return isDeviceCommit(data) ? [data] : [];
  });
}

function isDeviceCommit(value: unknown): value is DeviceCommit {
  return typeof value === "object" && value !== null
    && FIELDS.every((field) => typeof (value as Record<string, unknown>)[field] === "string");
}
