import type { FileState } from "#contexts/repos/domain/changed-file.entity.js";

export type CommitSummary = {
  hash: string;
  shortHash: string;
  // The first paragraph of the message
  summary: string;
  author: string;
  // When it was written, as "YYYY-MM-DD HH:MM" in the time of the PC
  date: string;
}

export type History = {
  commits: CommitSummary[];
  hasMore: boolean;
}

export type CommitFile = {
  path: string;
  // Only for renamed files
  oldPath?: string;
  status: FileState;
}

// Compared with its first parent, or with nothing if it has none
export type CommitDetails = CommitSummary & {
  // The rest of the message
  body: string;
  // The end of the message is missing
  messageTruncated: boolean;
  files: CommitFile[];
  // All the files that it changes, also the ones cut from the list
  total: number;
  truncated: boolean;
}
