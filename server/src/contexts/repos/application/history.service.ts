import { MAX_FILES, type RepoService } from "#contexts/repos/application/repo.service.js";
import type { CommitDetails, CommitFile, CommitSummary, History } from "#contexts/repos/domain/commit.entity.js";
import type { FileDiff } from "#contexts/repos/domain/file-diff.entity.js";
import {
  CommitNotFoundError,
  ContentNotLocalError,
  FileNotInCommitError,
  UnsupportedFileNameError,
} from "#contexts/repos/domain/repo.errors.js";
import type { GitHistoryClient, RawCommit } from "#contexts/repos/infrastructure/git-history.client.js";

export const PAGE_SIZE = 50;
// In characters, not bytes, so that none is cut in half
const MAX_SUMMARY_LENGTH = 200;
const MAX_AUTHOR_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 4000;
// Very long paths could make a big response even with few files
const MAX_FILES_BYTES = 64 * 1024;
// What Node puts in place of the bytes it can't decode, so the real name is lost
const REPLACEMENT_CHARACTER = "\ufffd";
// They could break a line or a list on the console
const CONTROL_REGEX = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

export type FileCommitDiff = Omit<FileDiff, "version">;

// Reading the history doesn't wait for the writes: a commit doesn't change the ones before it
export class HistoryService {
  constructor(
    private repoService: RepoService,
    private historyClient: GitHistoryClient,
  ) {}

  // from is the first commit of the first page, so that new commits don't move the others
  async getHistory(id: string, from: string | undefined, skip: number): Promise<History> {
    const { path } = await this.repoService.findLocation(id);
    if (from !== undefined) {
      await this.checkCommit(path, from);
    }
    const start = from ?? (await this.historyClient.getHead(path));
    if (start === null) {
      return { commits: [], hasMore: false };
    }

    // One more, to know if there are more
    const commits = await this.historyClient.getLog(path, start, skip, PAGE_SIZE + 1);
    return {
      commits: commits.slice(0, PAGE_SIZE).map(cleanSummary),
      hasMore: commits.length > PAGE_SIZE,
    };
  }

  async getCommit(id: string, hash: string): Promise<CommitDetails> {
    const { path } = await this.repoService.findLocation(id);
    await this.checkCommit(path, hash);
    const commit = await this.historyClient.getCommit(path, hash);
    const { files, truncated } = await this.historyClient.getChanges(path, commit.parent, hash);

    const listed: CommitFile[] = [];
    let bytes = 0;
    for (const { path: filePath, oldPath, status } of files.slice(0, MAX_FILES)) {
      const file = { path: filePath, ...(oldPath !== undefined && { oldPath }), status };
      bytes += Buffer.byteLength(JSON.stringify(file));
      if (bytes > MAX_FILES_BYTES) {
        break;
      }
      listed.push(file);
    }

    const { shortHash, author, date } = commit;
    return {
      ...cleanSummary({ hash, shortHash, summary: "", author, date }),
      ...splitMessage(commit),
      files: listed,
      total: files.length,
      truncated: truncated || listed.length < files.length,
    };
  }

  // Only the files that the commit changes can be read
  async getDiff(id: string, hash: string, filePath: string): Promise<FileCommitDiff> {
    const { path } = await this.repoService.findLocation(id);
    await this.checkCommit(path, hash);
    const { parent } = await this.historyClient.getCommit(path, hash);
    const { files } = await this.historyClient.getChanges(path, parent, hash);

    const change = files.find((file) => file.path === filePath);
    if (!change) {
      throw new FileNotInCommitError();
    }
    if (filePath.includes(REPLACEMENT_CHARACTER) || change.oldPath?.includes(REPLACEMENT_CHARACTER)) {
      throw new UnsupportedFileNameError();
    }

    const { oldPath, status, type, oids } = change;
    const file = { path: filePath, ...(oldPath !== undefined && { oldPath }), status };
    // The patch of a symbolic link is its target, which can be an absolute path
    if (type !== "file") {
      return { ...file, kind: type, patch: null, truncated: false };
    }
    if (!(await this.historyClient.hasObjects(path, oids))) {
      throw new ContentNotLocalError();
    }
    const base = parent ?? (await this.historyClient.getEmptyTree(path));
    const { binary, patch, truncated } = await this.historyClient.getDiff(path, base, hash, filePath, oldPath);
    if (binary) {
      return { ...file, kind: "binary", patch: null, truncated: false };
    }

    return { ...file, kind: "text", patch, truncated };
  }

  // Only HEAD and what led to it, so that nothing else of the repo can be read
  private async checkCommit(path: string, hash: string): Promise<void> {
    if (!(await this.historyClient.isInHistory(path, hash))) {
      throw new CommitNotFoundError();
    }
  }
}

function cleanLine(text: string): string {
  return text.replace(CONTROL_REGEX, " ").trim();
}

function cut(text: string, length: number): string {
  return Array.from(text).slice(0, length).join("");
}

function cleanSummary({ summary, author, ...commit }: CommitSummary): CommitSummary {
  return {
    ...commit,
    summary: cut(cleanLine(summary), MAX_SUMMARY_LENGTH),
    author: cut(cleanLine(author), MAX_AUTHOR_LENGTH),
  };
}

// The first paragraph, in one line as git does, and the rest
function splitMessage({ message, isCut }: RawCommit) {
  const lines = message.split("\n").map((line) => line.replace(/\r$/, "").replace(CONTROL_REGEX, " ").trimEnd());
  const start = lines.findIndex((line) => line !== "");
  const rest = start === -1 ? [] : lines.slice(start);
  const end = rest.indexOf("");
  const title = (end === -1 ? rest : rest.slice(0, end)).join(" ").trim();
  const body = (end === -1 ? "" : rest.slice(end).join("\n")).replace(/^\n+|\n+$/g, "");

  const summary = cut(title, MAX_MESSAGE_LENGTH);
  const shortBody = cut(body, MAX_MESSAGE_LENGTH - Array.from(summary).length);
  return {
    summary,
    body: shortBody,
    messageTruncated: isCut || summary !== title || shortBody !== body,
  };
}
