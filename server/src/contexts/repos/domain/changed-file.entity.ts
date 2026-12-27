export type FileState =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "typechange"
  | "untracked"
  | "conflicted";

export type BlockedCode = "conflicts" | "not-supported" | "only-copy" | "filtered-file";

export type ChangedFile = {
  path: string;
  // Only for renamed files
  oldPath?: string;
  // Compared with the last commit
  status: FileState;
  // Sent back to commit what was seen, and not something newer. No two files share it.
  version: string;
  // Why it can't be committed, or null if it can
  blocked: BlockedCode | null;
}

export type RepoStatus = {
  branch: string | null;
  files: ChangedFile[];
  // All the changed files, also the ones cut from the list
  total: number;
  truncated: boolean;
  // The last commit and the branch, where the next one would go
  snapshot: string;
}
