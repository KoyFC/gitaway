export type FileState =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "typechange"
  | "untracked"
  | "conflicted";

export type ChangedFile = {
  path: string;
  // Only for renamed files
  oldPath?: string;
  // null if there is nothing to see on that side
  staged: FileState | null;
  unstaged: FileState | null;
}

export type RepoStatus = {
  branch: string | null;
  files: ChangedFile[];
  // All the changed files, also the ones cut from the list
  total: number;
  truncated: boolean;
}
