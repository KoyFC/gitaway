import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { GitTimeoutError, RepoWriteError } from "#contexts/repos/domain/repo.errors.js";
import type { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import type { GitOptions, GitRunner } from "#contexts/repos/infrastructure/git-runner.js";

const MAX_OUTPUT_BYTES = 64 * 1024;
// The paths that are asked for fit in a list, but a folder could have many under it
const MAX_INDEX_BYTES = 16 * 1024 * 1024;
// Git keeps these in its folder while an operation is not over
const IN_PROGRESS_NAMES = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"];

// Checked before passing to git what another git command printed
const OID_REGEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHORT_HASH_REGEX = /^[0-9a-f]{4,64}$/;

export type NewCommit = {
  tree: string;
  // null for the first commit
  parent: string | null;
  message: string;
  sign: boolean;
  // Ends git, and what it started to sign
  signal: AbortSignal;
}

// What the index has for a path
export type IndexEntry = {
  mode: string;
  oid: string;
}

// The git commands needed to change a repo. Paths always go through the standard input.
export class GitWriteClient {
  constructor(private runner: GitRunner, private gitClient: GitClient) {}

  async isLocked(path: string): Promise<boolean> {
    return this.hasGitFile(path, ["index.lock"]);
  }

  async isInProgress(path: string): Promise<boolean> {
    return this.hasGitFile(path, IN_PROGRESS_NAMES);
  }

  // Returns the events that have a hook. Never the output, which has the commands.
  async findHooks(path: string, events: string[]): Promise<string[]> {
    const found: string[] = [];
    for (const event of events) {
      try {
        const { code } = await this.runner.run(path, ["hook", "list", event], {
          maxBytes: MAX_OUTPUT_BYTES,
          okCodes: [1],
          keepHooksPath: true,
        });
        // Without a code it was cut, so there was a lot to list
        if (code !== 1) {
          found.push(event);
        }
      } catch (error) {
        if (error instanceof GitTimeoutError) {
          throw error;
        }
        console.error(error instanceof Error ? error.message : error);
        throw new RepoWriteError("not-supported", "Can't tell if this repo has hooks. Update git on the PC");
      }
    }

    return found;
  }

  // Fills another index with a commit, or leaves it empty without one
  async readTree(path: string, commit: string | null, indexFile: string): Promise<void> {
    const source = commit === null ? "--empty" : toOid(commit);
    await this.write(path, ["read-tree", source], { indexFile });
  }

  // The tree of a commit, or the empty one without it
  async getTree(path: string, commit: string | null): Promise<string> {
    const args = commit === null
      ? ["hash-object", "-t", "tree", "--stdin"]
      : ["rev-parse", "--verify", `${toOid(commit)}^{tree}`];

    return toOid(await this.output(path, args, commit === null ? { input: "" } : {}));
  }

  async removeFromIndex(path: string, filePaths: string[], indexFile: string): Promise<void> {
    const input = filePaths.map((filePath) => `${filePath}\0`).join("");
    await this.write(path, ["update-index", "--force-remove", "-z", "--stdin"], { input, indexFile });
  }

  async addToIndex(path: string, filePaths: string[], indexFile: string): Promise<void> {
    // In case a filter appears after checking that there is none
    const config = await this.gitClient.getDisabledFilters(path, true);
    const input = filePaths.map((filePath) => `${filePath}\0`).join("");
    await this.write(path, ["update-index", "--add", "-z", "--stdin"], { input, indexFile, config });
  }

  // What another index has for these paths. The ones that it doesn't have are left out.
  async listIndex(path: string, filePaths: string[], indexFile: string): Promise<Map<string, IndexEntry>> {
    // ls-files can't read paths from the input. They fit in the arguments, as they fit in a list.
    const args = ["--literal-pathspecs", "ls-files", "-z", "--stage", "--", ...filePaths];
    const { stdout, truncated } = await this.runner.run(path, args, { maxBytes: MAX_INDEX_BYTES, indexFile });
    if (truncated) {
      throw new Error("git ls-files was cut because of too much output");
    }

    const wanted = new Set(filePaths);
    const entries = new Map<string, IndexEntry>();
    // "<mode> <object> <stage>\t<path>"
    for (const line of stdout.toString().split("\0")) {
      const tab = line.indexOf("\t");
      const filePath = line.slice(tab + 1);
      // A path that is a folder here also matches what is inside
      if (tab !== -1 && wanted.has(filePath)) {
        const [mode = "", oid = ""] = line.slice(0, tab).split(" ");
        entries.set(filePath, { mode, oid });
      }
    }

    return entries;
  }

  // Writes the real index. Each line is "<mode> <object>\t<path>", and mode 0 removes the path.
  async writeIndex(path: string, lines: string[]): Promise<void> {
    const input = lines.map((line) => `${line}\0`).join("");
    await this.write(path, ["update-index", "-z", "--index-info"], { input });
  }

  // Git would stop a merge or a squash to let the user write the message
  async hasMergeMessage(path: string): Promise<boolean> {
    return this.hasGitFile(path, ["MERGE_MSG", "SQUASH_MSG"]);
  }

  async isRefLocked(path: string, ref: string): Promise<boolean> {
    return this.hasGitFile(path, [`${ref}.lock`, "HEAD.lock"]);
  }

  // Whether git knows who the author and the committer are, without making them up
  async hasIdentity(path: string): Promise<boolean> {
    for (const name of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
      try {
        await this.output(path, ["var", name], { config: [["user.useConfigOnly", "true"]] });
      } catch (error) {
        if (error instanceof GitTimeoutError) {
          throw error;
        }
        return false;
      }
    }

    return true;
  }

  // Without the spaces and empty lines that git would remove. Lines with "#" are kept.
  async cleanMessage(path: string, message: string): Promise<string> {
    return this.output(path, ["stripspace"], { input: message });
  }

  async writeTree(path: string, indexFile: string): Promise<string> {
    return toOid(await this.output(path, ["write-tree"], { write: true, indexFile }));
  }

  async mustSign(path: string): Promise<boolean> {
    const value = await this.output(path, ["config", "--type=bool", "--get", "commit.gpgSign"], { okCodes: [1] });

    return value.trim() === "true";
  }

  // Creates the object, which is not in any branch yet
  async createCommit(path: string, { tree, parent, message, sign, signal }: NewCommit): Promise<string> {
    const parents = parent === null ? [] : ["-p", toOid(parent)];
    const args = ["commit-tree", ...(sign ? ["-S"] : []), ...parents, "-F", "-", tree];

    return toOid(await this.output(path, args, { write: true, input: message, signal }));
  }

  // null with a detached HEAD
  async getHeadRef(path: string): Promise<string | null> {
    const ref = await this.output(path, ["symbolic-ref", "--quiet", "HEAD"], { okCodes: [1] });

    return ref.trimEnd() || null;
  }

  // null if it points to no commit
  async getRef(path: string, ref: string): Promise<string | null> {
    const oid = await this.output(path, ["rev-parse", "--verify", "--quiet", ref], { okCodes: [1] });

    return oid === "" ? null : toOid(oid);
  }

  async getShortHash(path: string, oid: string): Promise<string> {
    return toShortHash(await this.output(path, ["rev-parse", "--verify", "--short", oid]));
  }

  // Only if the branch is still where it was. The operation is left in the reflog.
  async moveBranch(path: string, ref: string, newOid: string, oldOid: string, operation: string): Promise<void> {
    const args = ["update-ref", "--create-reflog", "-m", `commit (gitaway ${operation})`, ref, toOid(newOid), toOid(oldOid)];
    await this.output(path, args, { write: true, config: [["core.logAllRefUpdates", "true"]] });
  }

  // The commit of an operation, if it was made. The branch reflogs are searched too,
  // because HEAD may have been on another branch when it was.
  async findCommit(path: string, operation: string): Promise<string | null> {
    // git fails when asked for a HEAD that has no commits
    const head = await this.getRef(path, "HEAD");
    const args = [
      "log",
      "-g",
      "--no-show-signature",
      `--grep-reflog=${operation}`,
      "--format=%h",
      "-n",
      "1",
      ...(head === null ? [] : ["HEAD"]),
      "--branches",
    ];
    const hash = await this.output(path, args);

    return hash === "" ? null : toShortHash(hash);
  }

  // For the commands whose output is used, so it must be complete
  private async output(path: string, args: string[], options: Omit<GitOptions, "maxBytes"> = {}): Promise<string> {
    const { stdout, truncated } = await this.runner.run(path, args, { maxBytes: MAX_OUTPUT_BYTES, ...options });
    if (truncated) {
      throw new Error(`git ${args[0]} was cut because of too much output`);
    }

    return stdout.toString();
  }

  private async write(path: string, args: string[], options: Omit<GitOptions, "maxBytes" | "write">): Promise<void> {
    const { truncated } = await this.runner.run(path, args, { maxBytes: MAX_OUTPUT_BYTES, write: true, ...options });
    // git was ended before it could finish
    if (truncated) {
      throw new Error(`git ${args[0]} was cut because of too much output`);
    }
  }

  // Git says where each one is, which is not always .git, as in worktrees
  private async hasGitFile(path: string, names: string[]): Promise<boolean> {
    const args = ["rev-parse", ...names.flatMap((name) => ["--git-path", name])];
    const { stdout } = await this.runner.run(path, args, { maxBytes: MAX_OUTPUT_BYTES });

    // They can be relative to the repo
    return stdout.toString().trimEnd().split("\n").some((file) => existsSync(resolve(path, file)));
  }
}

function toOid(output: string): string {
  const oid = output.trimEnd();
  if (!OID_REGEX.test(oid)) {
    throw new Error("git did not print an object id");
  }
  return oid;
}

function toShortHash(output: string): string {
  const hash = output.trimEnd();
  if (!SHORT_HASH_REGEX.test(hash)) {
    throw new Error("git did not print a hash");
  }
  return hash;
}
