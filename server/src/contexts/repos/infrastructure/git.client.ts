import type { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { parseStatus, type ParsedStatus } from "#contexts/repos/infrastructure/status-parser.js";

const MAX_LINE_BYTES = 8192;
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_STATUS_BYTES = 16 * 1024 * 1024;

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

  // Filters (Git LFS, for example) are programs that git runs on the files
  // to compare them. There is no option to turn them all off, only one by one.
  private async getDisabledFilters(path: string): Promise<[string, string][]> {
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
      [`filter.${name}.required`, "false"],
    ]);
  }
}
