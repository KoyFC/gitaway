import type { FileState } from "#contexts/repos/domain/changed-file.entity.js";

// "submodule" is any repo inside the repo, also if it is untracked
export type DiffKind = "text" | "binary" | "symlink" | "submodule" | "conflict";

export type FileDiff = {
  path: string;
  // Only for renamed files
  oldPath?: string;
  status: FileState;
  kind: DiffKind;
  // Unified diff from the first "@@" line on, or null if kind is not "text".
  // Empty if the content is the same: pure renames, mode changes and empty files.
  patch: string | null;
  truncated: boolean;
  // As in the status
  version: string;
}
