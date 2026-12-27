export class RepoNotFoundError extends Error {
  constructor() {
    super("Repo not found");
    this.name = "RepoNotFoundError";
  }
}

export class FileNotChangedError extends Error {
  constructor() {
    super("The file has no changes");
    this.name = "FileNotChangedError";
  }
}

export class UnsupportedFileNameError extends Error {
  constructor() {
    super("Only files with UTF-8 names can be read");
    this.name = "UnsupportedFileNameError";
  }
}

export class GitTimeoutError extends Error {
  constructor() {
    super("Git took too long to answer");
    this.name = "GitTimeoutError";
  }
}

export type WriteErrorCode = "nothing-to-commit" | "missing-identity" | "repo-busy" | "content-changed" | "has-hooks"
  | "filtered-file" | "signing-failed" | "in-progress" | "conflicts" | "detached-head" | "only-copy"
  | "too-many-files" | "not-supported" | "cancelled" | "git-failed";

// Why a file can't be committed, or a repo was not changed. The message is shown to the user.
export class RepoWriteError extends Error {
  constructor(readonly code: WriteErrorCode, message: string) {
    super(message);
    this.name = "RepoWriteError";
  }
}
