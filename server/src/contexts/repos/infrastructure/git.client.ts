import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseDiff, type ParsedDiff } from "#contexts/repos/infrastructure/diff-parser.js";
import type { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { parseStatus, type ParsedStatus } from "#contexts/repos/infrastructure/status-parser.js";

const MAX_LINE_BYTES = 8192;
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_STATUS_BYTES = 16 * 1024 * 1024;
// The paths of a whole list and the names of their filters
const MAX_ATTR_BYTES = 1024 * 1024;
// Much more than what we return, because long lines are cut after reading them
const MAX_DIFF_BYTES = 4 * 1024 * 1024;

// They fix the format, whatever the user's git settings are, and turn off external programs
const DIFF_OPTIONS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-relative",
  "--unified=3",
  "--inter-hunk-context=0",
  "--find-renames",
  "--submodule=short",
  "--ignore-submodules=dirty",
];

export class GitClient {
  constructor(private runner: GitRunner) {}

  // false if git would work on another folder, as with a broken .git inside
  // another repo, or a core.worktree setting that points somewhere else
  async isRepoRoot(path: string): Promise<boolean> {
    const { stdout } = await this.runner.run(path, ["rev-parse", "--show-toplevel"], { maxBytes: MAX_LINE_BYTES });

    return stdout.toString() === `${path}\n`;
  }

  // Also works in repos without commits. Returns null with a detached HEAD.
  async getBranch(path: string): Promise<string | null> {
    const { stdout, code } = await this.runner.run(path, ["symbolic-ref", "--short", "--quiet", "HEAD"], {
      maxBytes: MAX_LINE_BYTES,
      okCodes: [1],
    });

    return code === 0 ? stdout.toString().trimEnd() : null;
  }

  async getStatus(path: string): Promise<ParsedStatus & { truncated: boolean }> {
    const args = [
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=all",
      "--find-renames",
      // Otherwise git runs again inside every submodule, with its own settings
      "--ignore-submodules=dirty",
    ];
    const { stdout, truncated } = await this.runner.run(path, args, {
      maxBytes: MAX_STATUS_BYTES,
      config: await this.getDisabledFilters(path),
    });

    return { ...parseStatus(stdout), truncated };
  }

  // The path must come from getStatus. Compares the file on the disk with the last commit.
  async getDiff(path: string, filePath: string): Promise<ParsedDiff> {
    return this.runDiff(path, ["--literal-pathspecs", "diff", ...DIFF_OPTIONS, "HEAD", "--", filePath]);
  }

  // Compares it with an object, for the files that git would not pair with the one of HEAD
  async getBlobDiff(path: string, oid: string, filePath: string): Promise<ParsedDiff> {
    return this.runDiff(path, ["--literal-pathspecs", "diff", ...DIFF_OPTIONS, oid, "--", filePath]);
  }

  // What git has, for a file that is not on the disk any more
  async getIndexDiff(path: string, filePaths: string[]): Promise<ParsedDiff> {
    return this.runDiff(path, ["--literal-pathspecs", "diff", "--cached", ...DIFF_OPTIONS, "--", ...filePaths]);
  }

  // git diff ignores untracked files, so they are compared with an empty one
  async getUntrackedDiff(path: string, filePath: string): Promise<ParsedDiff> {
    // The "./" is for a file called "-", which would mean the standard input
    return this.runDiff(path, ["diff", "--no-index", ...DIFF_OPTIONS, "--", "/dev/null", `./${filePath}`], [1]);
  }

  // Returns null if it's not there any more, or if it's outside the repo
  async getUntrackedType(path: string, filePath: string): Promise<"file" | "symlink" | "submodule" | null> {
    const fullPath = join(path, filePath);
    try {
      if ((await realpath(dirname(fullPath))) !== dirname(fullPath)) {
        return null;
      }
      const stats = await lstat(fullPath);
      if (stats.isSymbolicLink()) {
        return "symlink";
      }
      // git only lists an untracked folder, instead of its files, if it's another repo
      if (stats.isDirectory()) {
        return "submodule";
      }
      return stats.isFile() ? "file" : null;
    } catch {
      return null;
    }
  }

  // The paths that a filter would change when added, as Git LFS does
  async getFilteredPaths(path: string, filePaths: string[]): Promise<Set<string>> {
    if (filePaths.length === 0) {
      return new Set();
    }
    const { stdout, truncated } = await this.runner.run(path, ["check-attr", "-z", "--stdin", "filter"], {
      maxBytes: MAX_ATTR_BYTES,
      input: filePaths.map((filePath) => `${filePath}\0`).join(""),
    });
    if (truncated) {
      throw new Error("git check-attr was cut because of too much output");
    }

    // <path> NUL filter NUL <value> NUL, for each one
    const fields = stdout.toString().split("\0");
    const filtered = new Set<string>();
    for (let i = 0; i + 2 < fields.length; i += 3) {
      const value = fields[i + 2];
      if (value !== "unspecified" && value !== "unset") {
        filtered.add(fields[i] ?? "");
      }
    }

    return filtered;
  }

  private async runDiff(path: string, args: string[], okCodes: number[] = []): Promise<ParsedDiff> {
    const { stdout, truncated } = await this.runner.run(path, args, {
      maxBytes: MAX_DIFF_BYTES,
      okCodes,
      config: await this.getDisabledFilters(path),
    });

    return parseDiff(stdout, truncated);
  }

  // Filters (Git LFS, for example) are programs that git runs on the files
  // to compare them. There is no option to turn them all off, only one by one.
  // With "required", git fails instead of storing a file without its filter.
  private async getDisabledFilters(path: string, required = false): Promise<[string, string][]> {
    const { stdout, truncated } = await this.runner.run(
      path,
      ["config", "-z", "--name-only", "--get-regexp", "^filter\\."],
      { maxBytes: MAX_CONFIG_BYTES, okCodes: [1] },
    );
    if (truncated) {
      throw new Error("Too many git filters to turn them off");
    }

    const names = new Set<string>();
    for (const key of stdout.toString().split("\0")) {
      // filter.<name>.<setting>, where the name can have dots
      const name = key.slice("filter.".length, key.lastIndexOf("."));
      if (name) {
        names.add(name);
      }
    }

    return [...names].flatMap((name): [string, string][] => [
      [`filter.${name}.clean`, ""],
      [`filter.${name}.process`, ""],
      [`filter.${name}.required`, String(required)],
    ]);
  }
}
