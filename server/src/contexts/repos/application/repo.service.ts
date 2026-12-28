import type { WriteQueue } from "#contexts/repos/application/write.queue.js";
import type {
  BlockedCode,
  ChangedFile,
  FileState,
  RepoStatus,
} from "#contexts/repos/domain/changed-file.entity.js";
import type { FileDiff } from "#contexts/repos/domain/file-diff.entity.js";
import type { Repo, RepoList, RepoLocation } from "#contexts/repos/domain/repo.entity.js";
import {
  FileNotChangedError,
  GitTimeoutError,
  RepoNotFoundError,
  RepoWriteError,
  UnsupportedFileNameError,
} from "#contexts/repos/domain/repo.errors.js";
import { getFileStat, getFileVersion, getSnapshot } from "#contexts/repos/infrastructure/file-version.js";
import type { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";
import type { StatusEntry } from "#contexts/repos/infrastructure/status-parser.js";

const MAX_REPOS = 200;
// How many repos are asked for their branch at the same time
const BATCH_SIZE = 8;
// What Node puts in place of the bytes it can't decode, so the real name is lost
export const REPLACEMENT_CHARACTER = "\ufffd";
export const MAX_FILES = 200;
// Very long paths could make a big response even with few files
const MAX_FILES_BYTES = 64 * 1024;
// As long as the real ones, to count the bytes before computing them
const NO_VERSION = "0".repeat(16);
const LONGEST_BLOCKED: BlockedCode = "filtered-file";

export class RepoService {
  constructor(
    private locationRepository: RepoLocationRepository,
    private gitClient: GitClient,
    private queue: WriteQueue,
  ) {}

  // canWrite is asked here, as the path of a repo doesn't leave the server
  async findAll(canWrite: (path: string) => boolean): Promise<RepoList> {
    const locations = await this.locationRepository.findAll();
    const repos: Repo[] = [];

    for (let i = 0; i < Math.min(locations.length, MAX_REPOS); i += BATCH_SIZE) {
      const batch = locations.slice(i, Math.min(i + BATCH_SIZE, MAX_REPOS));
      const results = await Promise.all(batch.map(async (location) => {
        const repo = await this.describe(location);
        return repo && { ...repo, canWrite: canWrite(location.path) };
      }));
      repos.push(...results.filter((repo) => repo !== null));
    }

    return { repos, truncated: locations.length > MAX_REPOS };
  }

  async getStatus(id: string): Promise<RepoStatus> {
    const { path } = await this.findLocation(id);
    // So that it doesn't show a change that is half done
    await this.queue.idle(id);
    const status = await this.gitClient.getStatus(path);
    const { branch, entries, truncated } = status;

    const listed = cutFiles(entries);
    const blocked = await this.findBlocked(path, listed);
    const files = await Promise.all(listed.map(async (entry, i) => {
      const version = getFileVersion(entry, await getFileStat(path, entry.path));
      return toChangedFile(entry, version, (blocked[i]?.code ?? null) as BlockedCode | null);
    }));

    return {
      branch,
      files,
      total: entries.length,
      truncated: truncated || files.length < entries.length,
      snapshot: getSnapshot(status),
    };
  }

  // Why each file can't be committed, or null if it can
  async findBlocked(path: string, entries: StatusEntry[]): Promise<(RepoWriteError | null)[]> {
    const blocked = entries.map(getBlockedByStatus);
    // Deleted files are not added, so their filters don't matter
    const added = entries.filter((entry, i) => !blocked[i] && getFileState(entry) !== "deleted");
    const filtered = await this.gitClient.getFilteredPaths(path, added.map((entry) => entry.path));

    return entries.map((entry, i) => blocked[i] ?? (filtered.has(entry.path) && getFileState(entry) !== "deleted"
      ? new RepoWriteError("filtered-file", "This file uses a git filter (as Git LFS does). Commit it on the PC")
      : null));
  }

  // Only files in the current status can be read. That leaves out ignored files,
  // the .git folder and anything outside the repo, without having to clean the path.
  async getDiff(id: string, filePath: string): Promise<FileDiff> {
    const { path } = await this.findLocation(id);
    const { entries } = await this.gitClient.getStatus(path);

    const entry = entries.find((entry) => entry.path === filePath);
    if (!entry) {
      throw new FileNotChangedError();
    }
    if (filePath.includes(REPLACEMENT_CHARACTER)) {
      throw new UnsupportedFileNameError();
    }

    const { staged, unstaged, objects } = entry;
    const status = getFileState(entry);
    let type = [staged, unstaged].some((change) => change?.type === "submodule") ? "submodule"
      : [staged, unstaged].some((change) => change?.type === "symlink") ? "symlink"
      : "file";
    // Git doesn't say what is on the disk of an untracked file
    if (unstaged?.state === "untracked" && type !== "submodule") {
      const diskType = await this.gitClient.getUntrackedType(path, filePath);
      if (!diskType) {
        throw new FileNotChangedError();
      }
      type = diskType === "file" ? type : diskType;
    }

    // Before the diff, so that a change in between makes it old
    const version = getFileVersion(entry, await getFileStat(path, filePath));
    const oldPath = staged?.oldPath ?? unstaged?.oldPath;
    const file = { path: filePath, ...(oldPath !== undefined && { oldPath }), status, version };
    if (status === "conflicted") {
      return { ...file, kind: "conflict", patch: null, truncated: false };
    }
    // The patch of a symbolic link is its target, which can be an absolute path
    if (type !== "file") {
      return { ...file, kind: type as "symlink" | "submodule", patch: null, truncated: false };
    }

    let diff;
    if (isOnlyCopy(entry)) {
      diff = await this.gitClient.getIndexDiff(path, oldPath === undefined ? [filePath] : [oldPath, filePath]);
    } else if (status === "added" || status === "untracked") {
      diff = await this.gitClient.getUntrackedDiff(path, filePath);
    } else if (objects && (oldPath !== undefined || (staged?.state === "deleted" && unstaged))) {
      // A file rewritten after the rename, or one that is only on the disk
      diff = await this.gitClient.getBlobDiff(path, objects.headOid, filePath);
    } else {
      diff = await this.gitClient.getDiff(path, filePath);
    }
    const { binary, patch, truncated } = diff;
    if (binary) {
      return { ...file, kind: "binary", patch: null, truncated: false };
    }

    return { ...file, kind: "text", patch, truncated };
  }

  async findLocation(id: string): Promise<RepoLocation> {
    const location = await this.locationRepository.findById(id);
    // The folder could have been deleted or replaced after the search
    if (!location || !(await this.isReadable(location))) {
      throw new RepoNotFoundError();
    }

    return location;
  }

  private async isReadable({ name, path }: RepoLocation): Promise<boolean> {
    try {
      return await this.gitClient.isRepoRoot(path);
    } catch (error) {
      if (error instanceof GitTimeoutError) {
        throw error;
      }
      console.warn(`Can't read repo ${name}: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  }

  // Returns null if git can't read the repo, so that one broken repo doesn't hide the rest
  private async describe({ id, name, path }: RepoLocation): Promise<Omit<Repo, "canWrite"> | null> {
    try {
      if (!(await this.gitClient.isRepoRoot(path))) {
        return null;
      }
      return { id, name, branch: await this.gitClient.getBranch(path) };
    } catch (error) {
      console.warn(`Skipping repo ${name}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }
}

// What changed since the last commit, whatever git has added
export function getFileState({ staged, unstaged }: StatusEntry): FileState {
  if (unstaged?.state === "conflicted") {
    return "conflicted";
  }
  if (!staged || !unstaged) {
    return (staged ?? unstaged)?.state ?? "modified";
  }
  if (unstaged.state === "deleted") {
    return "deleted";
  }
  // Removed from git, but still on the disk
  if (staged.state === "deleted" && unstaged.state === "untracked") {
    return "modified";
  }
  return staged.state;
}

// The version that was added to git would be lost, because it is not on the disk
function isOnlyCopy({ staged, unstaged }: StatusEntry): boolean {
  return unstaged?.state === "deleted" && staged !== null && staged.state !== "deleted";
}

function getBlockedByStatus(entry: StatusEntry): RepoWriteError | null {
  const { path, staged, unstaged } = entry;
  if (unstaged?.state === "conflicted") {
    return conflictsError();
  }
  if (path.includes(REPLACEMENT_CHARACTER) || staged?.oldPath?.includes(REPLACEMENT_CHARACTER)) {
    return new RepoWriteError("not-supported", "Files whose names are not UTF-8 can only be committed on the PC");
  }
  // git only lists an untracked folder, with its "/", if it is another repo
  if (path.endsWith("/") || staged?.type === "submodule" || unstaged?.type === "submodule") {
    return new RepoWriteError("not-supported", "Repos inside the repo can only be committed on the PC");
  }
  // Only after "git add -N"
  if (unstaged?.state === "renamed") {
    return new RepoWriteError("not-supported", "This rename can only be committed on the PC");
  }
  if (isOnlyCopy(entry)) {
    return new RepoWriteError("only-copy", "Git keeps the only copy of this file. Restore it on the PC first");
  }
  return null;
}

export function conflictsError(): RepoWriteError {
  return new RepoWriteError("conflicts", "Solve the conflicts on the PC first");
}

// The first items that fit in a response, counting each one as the JSON that describe gives
export function cutList<T>(items: T[], describe: (item: T) => unknown): T[] {
  const fitting: T[] = [];
  let bytes = 0;
  for (const item of items.slice(0, MAX_FILES)) {
    bytes += Buffer.byteLength(JSON.stringify(describe(item)));
    if (bytes > MAX_FILES_BYTES) {
      break;
    }
    fitting.push(item);
  }

  return fitting;
}

export function cutFiles(entries: StatusEntry[]): StatusEntry[] {
  return cutList(entries, (entry) => toChangedFile(entry, NO_VERSION, LONGEST_BLOCKED));
}

function toChangedFile(entry: StatusEntry, version: string, blocked: BlockedCode | null): ChangedFile {
  const { path, staged, unstaged } = entry;
  const oldPath = staged?.oldPath ?? unstaged?.oldPath;

  return {
    path,
    // Only set the key when it comes, because of exactOptionalPropertyTypes
    ...(oldPath !== undefined && { oldPath }),
    status: getFileState(entry),
    version,
    blocked,
  };
}
