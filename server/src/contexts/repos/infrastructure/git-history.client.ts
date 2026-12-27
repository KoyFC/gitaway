import type { FileState } from "#contexts/repos/domain/changed-file.entity.js";
import type { CommitFile, CommitSummary } from "#contexts/repos/domain/commit.entity.js";
import { GitTimeoutError } from "#contexts/repos/domain/repo.errors.js";
import { parseDiff, type ParsedDiff } from "#contexts/repos/infrastructure/diff-parser.js";
import type { GitOptions, GitOutput, GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { DIFF_OPTIONS } from "#contexts/repos/infrastructure/git.client.js";

const MAX_LINE_BYTES = 8192;
// A page of commits, whose authors and summaries git already cuts
const MAX_LOG_BYTES = 8 * 1024 * 1024;
// Much more than the part of a message that is returned
const MAX_COMMIT_BYTES = 64 * 1024;
const MAX_CHANGES_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_BYTES = 4 * 1024 * 1024;

// They fix what is printed, whatever the user's git settings are
const LOG_OPTIONS = [
  "--no-show-signature",
  "--no-notes",
  "--no-decorate",
  "--no-color",
  "--encoding=UTF-8",
  "--date=format-local:%Y-%m-%d %H:%M",
];
// git also cuts them by the width that they would take, which keeps the output small
const AUTHOR = "%<(200,trunc)%an";
const SUMMARY = "%<(200,trunc)%s";
const LOG_FIELDS = ["%H", "%h", AUTHOR, "%ad", SUMMARY];
const NULL_OID_REGEX = /^0+$/;

const STATES: Record<string, FileState> = {
  A: "added",
  D: "deleted",
  M: "modified",
  R: "renamed",
  T: "typechange",
};

export type RawCommit = Omit<CommitSummary, "summary"> & {
  parent: string | null;
  message: string;
  // Only the start of the message was read
  isCut: boolean;
}

export type CommitChange = CommitFile & {
  type: "file" | "symlink" | "submodule";
  // Of the content before and after, without the sides that don't have any
  oids: string[];
}

// The git commands that read the history. They all see the objects as they were committed.
export class GitHistoryClient {
  constructor(private runner: GitRunner) {}

  // null if the repo has no commits
  async getHead(path: string): Promise<string | null> {
    const args = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
    const { stdout, code } = await this.run(path, args, { maxBytes: MAX_LINE_BYTES, okCodes: [1] });

    return code === 0 ? stdout.toString().trimEnd() : null;
  }

  // If it is HEAD or one of its ancestors. The hash must be hexadecimal.
  async isInHistory(path: string, hash: string): Promise<boolean> {
    // Without commits in the branch, merge-base fails
    if ((await this.getHead(path)) === null) {
      return false;
    }
    // Not cat-file -t, which would follow a tag. A short hash is not printed as it was sent.
    const object = await this.run(path, ["cat-file", "--batch-check"], { maxBytes: MAX_LINE_BYTES, input: `${hash}\n` });
    if (!object.stdout.toString().startsWith(`${hash} commit `)) {
      return false;
    }
    const args = ["merge-base", "--is-ancestor", hash, "HEAD"];
    const { code } = await this.run(path, args, { maxBytes: MAX_LINE_BYTES, okCodes: [1] });

    return code === 0;
  }

  // The newest first, from a commit of the history
  async getLog(path: string, from: string, skip: number, count: number): Promise<CommitSummary[]> {
    const args = ["log", "-z", ...LOG_OPTIONS, `--format=${LOG_FIELDS.join("%x00")}`, `--skip=${skip}`, "-n", `${count}`, from, "--"];
    const { stdout } = await this.run(path, args, { maxBytes: MAX_LOG_BYTES });

    const fields = stdout.toString().split("\0");
    const commits: CommitSummary[] = [];
    // Each field ends with a NUL, so a cut one is not counted
    for (let i = 0; i + LOG_FIELDS.length < fields.length; i += LOG_FIELDS.length) {
      const [hash = "", shortHash = "", author = "", date = "", summary = ""] = fields.slice(i, i + LOG_FIELDS.length);
      commits.push({ hash, shortHash, summary, author, date });
    }

    return commits;
  }

  async getCommit(path: string, hash: string): Promise<RawCommit> {
    const format = ["%H", "%h", "%P", AUTHOR, "%ad", "%B"].join("%x00");
    const args = ["log", "--no-walk", ...LOG_OPTIONS, `--format=${format}`, hash, "--"];
    const { stdout, truncated } = await this.run(path, args, { maxBytes: MAX_COMMIT_BYTES });

    const [, shortHash = "", parents = "", author = "", date = "", ...message] = stdout.toString().split("\0");
    return {
      hash,
      shortHash,
      parent: parents.split(" ")[0] || null,
      author,
      date,
      message: message.join("\0"),
      isCut: truncated,
    };
  }

  // The files that a commit changes, compared with its parent
  async getChanges(path: string, parent: string | null, hash: string): Promise<{ files: CommitChange[]; truncated: boolean }> {
    const commits = parent === null ? ["--root", hash] : [parent, hash];
    const args = (renames: string) => ["diff-tree", "-r", "-z", "--no-commit-id", renames, ...commits, "--"];
    const options = { maxBytes: MAX_CHANGES_BYTES };
    let output: GitOutput;
    try {
      output = await this.run(path, args("--find-renames"), options);
    } catch (error) {
      if (error instanceof GitTimeoutError) {
        throw error;
      }
      // Pairing renames reads the files, which a partial clone may not have
      output = await this.run(path, args("--no-renames"), options);
    }

    return { files: parseChanges(output.stdout), truncated: output.truncated };
  }

  // What a commit without parents is compared with
  async getEmptyTree(path: string): Promise<string> {
    const args = ["hash-object", "-t", "tree", "--stdin"];
    const { stdout } = await this.run(path, args, { maxBytes: MAX_LINE_BYTES, input: "" });

    return stdout.toString().trimEnd();
  }

  // false if any of them would have to be downloaded
  async hasObjects(path: string, oids: string[]): Promise<boolean> {
    const input = oids.map((oid) => `${oid}\n`).join("");
    const { stdout } = await this.run(path, ["cat-file", "--batch-check"], { maxBytes: MAX_LINE_BYTES, input });

    return !stdout.toString().includes(" missing\n");
  }

  // Both paths must come from getChanges
  async getDiff(path: string, base: string, hash: string, filePath: string, oldPath?: string): Promise<ParsedDiff> {
    // A path also matches what is in a folder of that name, so the output starts at
    // this file and is cut before the next one
    const paths = oldPath === undefined ? [filePath] : [oldPath, filePath];
    // Without oldPath, the narrowed diff could pair it with a file that was not its pair
    const renames = oldPath === undefined ? ["--no-renames"] : [];
    const options = [...DIFF_OPTIONS, ...renames, `--skip-to=${filePath}`];
    const args = ["--literal-pathspecs", "diff", ...options, base, hash, "--", ...paths];
    const { stdout, truncated } = await this.run(path, args, { maxBytes: MAX_DIFF_BYTES });

    // No line of a patch starts like this
    const next = stdout.indexOf("\ndiff --git ");
    return next === -1 ? parseDiff(stdout, truncated) : parseDiff(stdout.subarray(0, next + 1), false);
  }

  private run(path: string, args: string[], options: GitOptions): Promise<GitOutput> {
    return this.runner.run(path, args, { ...options, rawObjects: true });
  }
}

// ":<mode> <mode> <oid> <oid> <status>" NUL <path> NUL, and a second path for a rename
function parseChanges(output: Buffer): CommitChange[] {
  const tokens = output.toString().split("\0");
  const files: CommitChange[] = [];

  // The last token is empty, or a path that was cut
  for (let i = 0; i + 2 < tokens.length; i += 2) {
    const [oldMode = "", newMode = "", oldOid = "", newOid = "", status = ""] = (tokens[i] ?? "").slice(1).split(" ");
    let filePath = tokens[i + 1] ?? "";
    let oldPath: string | undefined;
    if (status.startsWith("R")) {
      if (i + 3 >= tokens.length) {
        break;
      }
      oldPath = filePath;
      filePath = tokens[i + 2] ?? "";
      i++;
    }
    const modes = [oldMode, newMode];
    const type = modes.includes("160000") ? "submodule" : modes.includes("120000") ? "symlink" : "file";
    files.push({
      path: filePath,
      ...(oldPath !== undefined && { oldPath }),
      status: STATES[status[0] ?? ""] ?? "modified",
      type,
      oids: [oldOid, newOid].filter((oid) => !NULL_OID_REGEX.test(oid)),
    });
  }

  return files;
}
