import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { canWriteIn, type Device } from "#contexts/devices/domain/device.entity.js";
import { cutFiles, getFileState, type RepoService } from "#contexts/repos/application/repo.service.js";
import type { WriteQueue } from "#contexts/repos/application/write.queue.js";
import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";
import { GitTimeoutError, RepoReadOnlyError, RepoWriteError } from "#contexts/repos/domain/repo.errors.js";
import { getFileStat, getFileVersion, getSnapshot } from "#contexts/repos/infrastructure/file-version.js";
import type { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import type { GitWriteClient } from "#contexts/repos/infrastructure/git-write.client.js";
import type { StatusEntry } from "#contexts/repos/infrastructure/status-parser.js";
import { HttpError } from "#utils/http-error.js";

// What Node puts in place of the bytes it can't decode, so the real name is lost
const REPLACEMENT_CHARACTER = "\ufffd";
const NO_OID_REGEX = /^0+$/;
// The oldest ones are forgotten
const MAX_CANCELLED = 1000;
// In code points, for the history
const MAX_TITLE_LENGTH = 200;
// The reason of the aborts of close, to tell them from the ones that a device asks for
const STOPPING = Symbol("stopping");
// The ones that run when committing, or when moving the branch. write-tree runs
// post-index-change if it is set in the config, whatever core.hooksPath says.
const COMMIT_HOOKS = [
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "reference-transaction",
  "post-index-change",
];

export type CommitRequest = {
  // What the user saw, as in the status
  snapshot: string;
  // The versions of the files to commit
  files: string[];
  message: string;
  // Chosen by the client, so that sending it again doesn't commit twice
  operation: string;
}

// A file that the user chose, as it was when its version was checked
type ChosenFile = {
  entry: StatusEntry;
  stat: string[] | null;
}

// Every change to a repo goes through its queue. Inside it, never wait for the queue.
export class RepoWriteService {
  // Both by "<repo>:<operation>"
  private cancelled = new Set<string>();
  private running = new Map<string, AbortController>();
  private isClosing = false;

  constructor(
    private repoService: RepoService,
    private gitClient: GitClient,
    private writeClient: GitWriteClient,
    private queue: WriteQueue,
    // Told about each commit that is made
    private onCommit?: (commit: DeviceCommit) => void,
  ) {}

  // For when the server stops. No more commits are made, the ones that have not written
  // anything in their repo are given up, and it ends when the rest have ended.
  close(): Promise<void> {
    this.isClosing = true;
    for (const abort of this.running.values()) {
      abort.abort(STOPPING);
    }
    return this.queue.allIdle();
  }

  // Tells whether it can be committed, before writing the message
  previewCommit(id: string, snapshot: string, device: Device): Promise<{ branch: string }> {
    return this.queue.run(id, async () => {
      if (this.isClosing) {
        throw stoppingError();
      }
      const { path } = await this.repoService.findLocation(id);
      checkPermission(device, path);
      const { branch } = await this.checkRepo(path, snapshot);

      return { branch };
    });
  }

  // Returns the short hash
  commit(id: string, request: CommitRequest, device: Device): Promise<string> {
    return this.queue.run(id, async () => {
      const { name, path } = await this.repoService.findLocation(id);
      // Now and not when it was asked, as it can be taken away while waiting
      checkPermission(device, path);
      // Sent again because the answer was lost
      const made = await this.writeClient.findCommit(path, request.operation);
      if (made !== null) {
        return made;
      }

      const key = `${id}:${request.operation}`;
      if (this.cancelled.has(key)) {
        throw cancelledError();
      }
      // Only after looking for it, as a commit that was made must not be said to be refused.
      // Nothing is awaited from here until close can abort it.
      if (this.isClosing) {
        throw stoppingError();
      }
      // Before anything is awaited, so that a cancel can't be missed
      const abort = new AbortController();
      this.running.set(key, abort);
      let folder: string | undefined;
      try {
        folder = await mkdtemp(join(tmpdir(), "gitaway-commit-"));
        const hash = await this.createCommit(path, name, device.name, request, join(folder, "index"), abort.signal);
        console.log(`Commit ${hash} in ${name} from ${device.name}`);
        return hash;
      } finally {
        this.running.delete(key);
        if (folder !== undefined) {
          await rm(folder, { recursive: true, force: true });
        }
      }
    });
  }

  // null means that the commit was not made and never will be
  async cancelCommit(id: string, operation: string, device: Device): Promise<{ hash: string | null }> {
    // With a list, the path of the repo is needed first, so that a commit of another one is not
    // stopped. With true, nothing is awaited before the commit is stopped.
    if (device.write !== true) {
      const { path } = await this.repoService.findLocation(id);
      checkPermission(device, path);
    }
    const key = `${id}:${operation}`;
    // Not through the queue, where the commit itself may be
    this.cancelled.add(key);
    if (this.cancelled.size > MAX_CANCELLED) {
      const [oldest] = this.cancelled;
      this.cancelled.delete(oldest!);
    }
    this.running.get(key)?.abort();

    // Through the queue, to answer when the commit has ended
    return this.queue.run(id, async () => {
      const { path } = await this.repoService.findLocation(id);

      return { hash: await this.writeClient.findCommit(path, operation) };
    });
  }

  // Commits the last commit plus the chosen files, built in another index
  private async createCommit(
    path: string,
    name: string,
    device: string,
    { snapshot, files, message, operation }: CommitRequest,
    indexFile: string,
    signal: AbortSignal,
  ): Promise<string> {
    const { head, branch, entries } = await this.checkRepo(path, snapshot);
    const chosen = await this.chooseFiles(path, entries, files);
    checkNothingInTheWay(entries, chosen);

    // What the commit takes out, and what it takes from the disk
    const removed: string[] = [];
    const added: string[] = [];
    for (const { entry } of chosen) {
      if (entry.staged?.oldPath !== undefined) {
        removed.push(entry.staged.oldPath);
      }
      (getFileState(entry) === "deleted" ? removed : added).push(entry.path);
    }
    await orGitFailed(() => this.writeClient.readTree(path, head, indexFile));
    try {
      if (removed.length > 0) {
        await this.writeClient.removeFromIndex(path, removed, indexFile);
      }
      if (added.length > 0) {
        await this.writeClient.addToIndex(path, added, indexFile);
      }
    } catch (error) {
      // git fails if a file is gone, for example
      await checkUnchanged(path, chosen);
      return orGitFailed(() => Promise.reject(error));
    }
    await checkUnchanged(path, chosen);

    const tree = await orGitFailed(() => this.writeClient.writeTree(path, indexFile));
    if (tree === (await orGitFailed(() => this.writeClient.getTree(path, head)))) {
      throw new RepoWriteError("nothing-to-commit", "The checked files have no changes to commit");
    }
    const cleaned = await orGitFailed(() => this.writeClient.cleanMessage(path, message));
    if (cleaned === "") {
      throw new HttpError(400, "The message must not be empty");
    }
    const sign = await orGitFailed(() => this.writeClient.mustSign(path));
    let commit: string;
    try {
      commit = await this.writeClient.createCommit(path, { tree, parent: head, message: cleaned, sign, signal });
    } catch (error) {
      if (signal.aborted) {
        throw abortedError(signal);
      }
      console.error(error instanceof Error ? error.message : error);
      if (sign) {
        throw new RepoWriteError("signing-failed", "The commit could not be signed. Its key may need the password on the PC");
      }
      throw gitFailedError();
    }
    if (signal.aborted) {
      throw abortedError(signal);
    }

    // Signing can take long, and git on the PC doesn't wait for the queue
    const now = await this.checkRepo(path, snapshot);
    for (const { entry } of chosen) {
      const current = now.entries.find((other) => other.path === entry.path);
      if (!current || !isDeepStrictEqual(getIndexState(current), getIndexState(entry))) {
        throw changedError();
      }
    }
    await checkUnchanged(path, chosen);
    checkNothingInTheWay(now.entries, chosen);
    const ref = `refs/heads/${branch}`;
    if ((await this.writeClient.getHeadRef(path)) !== ref) {
      throw snapshotError();
    }
    const lines = await this.prepareIndex(path, name, chosen, [...removed, ...added], indexFile, tree.length);
    if (signal.aborted) {
      throw abortedError(signal);
    }
    // Before the branch moves. Otherwise the PC would show the commit as undone.
    await this.writeIndex(path, lines);

    try {
      await this.writeClient.moveBranch(path, ref, commit, head ?? "0".repeat(tree.length), operation);
    } catch (error) {
      // Git may have moved it anyway. Its reflog is written before, so it is not proof.
      const current = await this.writeClient.getRef(path, ref);
      if (current !== commit) {
        console.error(error instanceof Error ? error.message : error);
        if (current !== head) {
          throw snapshotError();
        }
        if (await this.writeClient.isRefLocked(path, ref)) {
          throw refBusyError();
        }
        throw gitFailedError();
      }
    }

    // Now that the commit exists, and before anything else can fail
    this.record({ date: new Date().toISOString(), device, repo: name, branch, hash: commit, title: getTitle(cleaned) });

    return this.writeClient.getShortHash(path, commit);
  }

  // The commit is made, so the client is told even if it can't be written down
  private record(commit: DeviceCommit): void {
    try {
      this.onCommit?.(commit);
    } catch (error) {
      console.error(`Can't add the commit to the history: ${error instanceof Error ? error.message : error}`);
    }
  }

  // What has to be true whatever the chosen files are. The order matters.
  private async checkRepo(path: string, snapshot: string) {
    if (await this.writeClient.isLocked(path)) {
      throw busyError();
    }
    const status = await this.gitClient.getStatus(path);
    const { head, branch, entries, truncated, hasRepeatedPaths } = status;
    if (truncated) {
      throw cutStatusError();
    }
    if ((await this.writeClient.isInProgress(path)) || (await this.writeClient.hasMergeMessage(path))) {
      throw inProgressError();
    }
    if (entries.some(({ unstaged }) => unstaged?.state === "conflicted")) {
      throw conflictsError();
    }
    if (branch === null) {
      throw new RepoWriteError("detached-head", "This repo is not on a branch, so the commit could be lost. Switch to one on the PC");
    }
    // The real name is lost, so it would move another branch
    if (branch.includes(REPLACEMENT_CHARACTER)) {
      throw new RepoWriteError("not-supported", "The name of this branch is not UTF-8. Commit on the PC");
    }
    if (getSnapshot(status) !== snapshot) {
      throw snapshotError();
    }
    // What was seen would not include one of them
    if (hasRepeatedPaths) {
      throw new RepoWriteError("not-supported", "Two files have names that can't be told apart here. Commit on the PC");
    }
    const hooks = await this.writeClient.findHooks(path, COMMIT_HOOKS);
    if (hooks.length > 0) {
      throw new RepoWriteError("has-hooks", `This repo has hooks (${hooks.join(", ")}), which gitaway does not run. Commit on the PC`);
    }
    if (!(await this.writeClient.hasIdentity(path))) {
      throw new RepoWriteError("missing-identity", "Git does not know your name or email. Set user.name and user.email on the PC");
    }

    return { head, branch, entries };
  }

  // The files of the list that have these versions, if all of them can be committed
  private async chooseFiles(path: string, entries: StatusEntry[], versions: string[]): Promise<ChosenFile[]> {
    const listed = await Promise.all(cutFiles(entries).map(async (entry) => {
      // Before the version, so that nothing can change unnoticed from here on
      const stat = await getFileStat(path, entry.path);
      return { entry, stat, version: getFileVersion(entry, stat) };
    }));
    const chosen = versions.map((version) => {
      const file = listed.find((file) => file.version === version);
      if (!file) {
        throw changedError();
      }
      return file;
    });

    const blocked = await this.repoService.findBlocked(path, chosen.map(({ entry }) => entry));
    const reason = blocked.find((error) => error !== null);
    if (reason) {
      throw reason;
    }

    return chosen;
  }

  // The lines that make the real index have the same as the commit for these paths
  private async prepareIndex(
    path: string,
    name: string,
    chosen: ChosenFile[],
    paths: string[],
    indexFile: string,
    oidLength: number,
  ): Promise<string[]> {
    const unique = [...new Set(paths)];
    const committed = await orGitFailed(() => this.writeClient.listIndex(path, unique, indexFile));

    // A version that was added to git and is replaced. Git keeps it for a while.
    for (const { entry: { path: filePath, staged, objects } } of chosen) {
      const oid = staged && staged.state !== "deleted" ? objects?.indexOid : undefined;
      if (oid !== undefined && !NO_OID_REGEX.test(oid) && oid !== committed.get(filePath)?.oid) {
        console.log(`Replacing the staged version of ${JSON.stringify(filePath)} in ${name}: ${oid}`);
      }
    }

    // The removals first, so that they can't remove what is added
    return [
      ...unique.filter((filePath) => !committed.has(filePath)).map((filePath) => `0 ${"0".repeat(oidLength)}\t${filePath}`),
      ...[...committed].map(([filePath, { mode, oid }]) => `${mode} ${oid}\t${filePath}`),
    ];
  }

  private async writeIndex(path: string, lines: string[]): Promise<void> {
    try {
      await this.writeClient.writeIndex(path, lines);
    } catch (error) {
      if (await this.writeClient.isLocked(path)) {
        throw busyError();
      }
      await orGitFailed(() => Promise.reject(error));
    }
  }
}

function getTitle(message: string): string {
  const [line = ""] = message.split("\n");
  return [...line].slice(0, MAX_TITLE_LENGTH).join("");
}

function checkPermission(device: Device, path: string): void {
  if (!canWriteIn(device, path)) {
    throw new RepoReadOnlyError();
  }
}

async function checkUnchanged(path: string, chosen: ChosenFile[]): Promise<void> {
  for (const { entry, stat } of chosen) {
    if (!isDeepStrictEqual(await getFileStat(path, entry.path), stat)) {
      throw changedError();
    }
  }
}

// What git has for a file, without what is only on the disk
function getIndexState({ staged, objects }: StatusEntry): unknown {
  return [staged, objects?.headMode, objects?.indexMode, objects?.headOid, objects?.indexOid];
}

// git would silently drop what the index has under an added file, or as a folder
// above it. The commit starts from the last one, so what that one has counts too.
function checkNothingInTheWay(entries: StatusEntry[], chosen: ChosenFile[]): void {
  const chosenPaths = new Set(chosen.map(({ entry }) => entry.path));
  const added = chosen.filter(({ entry }) => getFileState(entry) !== "deleted").map(({ entry }) => entry.path);
  const others = entries
    .filter((entry) => !chosenPaths.has(entry.path))
    .flatMap(({ path, staged, unstaged }) => [
      // Git doesn't have an untracked file, so it can't be dropped
      ...(staged === null && unstaged?.state === "untracked" ? [] : [path]),
      ...(staged?.oldPath !== undefined ? [staged.oldPath] : []),
    ]);

  if (added.some((file) => others.some((other) => other.startsWith(`${file}/`) || file.startsWith(`${other}/`)))) {
    throw new RepoWriteError("not-supported", "A file and a folder have the same name. Check both, or commit on the PC");
  }
}

function busyError(lock = ".git/index.lock"): RepoWriteError {
  return new RepoWriteError(
    "repo-busy",
    `Another git is using this repo. Try again in a moment. If it goes on, check ${lock} on the PC`,
  );
}

// The lock of the branch or of HEAD
function refBusyError(): RepoWriteError {
  return busyError("the .lock files in .git");
}

function changedError(): RepoWriteError {
  return new RepoWriteError("content-changed", "A file changed since you saw it. Check it again");
}

function inProgressError(): RepoWriteError {
  return new RepoWriteError("in-progress", "This repo has a merge or a rebase in progress. End it on the PC");
}

function conflictsError(): RepoWriteError {
  return new RepoWriteError("conflicts", "Solve the conflicts on the PC first");
}

function cutStatusError(): RepoWriteError {
  return new RepoWriteError("too-many-files", "This repo has too many changes to do this safely. Do it on the PC");
}

function gitFailedError(): RepoWriteError {
  return new RepoWriteError("git-failed", "Git could not do it. Try it on the PC");
}

function snapshotError(): RepoWriteError {
  return new RepoWriteError("content-changed", "The branch changed since you saw it. Check it again");
}

function cancelledError(): RepoWriteError {
  return new RepoWriteError("cancelled", "This commit was cancelled");
}

// The console takes a 503 as "not committed", so only for what is surely not
function stoppingError(): HttpError {
  return new HttpError(503, "gitaway is stopping on the PC. Try again in a moment", "stopping");
}

function abortedError(signal: AbortSignal): Error {
  return signal.reason === STOPPING ? stoppingError() : cancelledError();
}

// The detail stays in the console. A timeout is told apart.
async function orGitFailed<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof GitTimeoutError) {
      throw error;
    }
    console.error(error instanceof Error ? error.message : error);
    throw gitFailedError();
  }
}
