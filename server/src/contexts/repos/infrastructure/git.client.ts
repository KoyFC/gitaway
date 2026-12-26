import type { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";

const MAX_LINE_BYTES = 8192;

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
}
