export class RepoNotFoundError extends Error {
  constructor() {
    super("Repo not found");
    this.name = "RepoNotFoundError";
  }
}

export class RepoReadOnlyError extends Error {
  constructor() {
    super("This device can't commit in this repo");
    this.name = "RepoReadOnlyError";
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

export class CommitNotFoundError extends Error {
  constructor() {
    super("Commit not found");
    this.name = "CommitNotFoundError";
  }
}

export class FileNotInCommitError extends Error {
  constructor() {
    super("The commit does not change this file");
    this.name = "FileNotInCommitError";
  }
}

// As in a partial clone, where git only downloads some files
export class ContentNotLocalError extends Error {
  constructor() {
    super("The content of this file is not on the PC");
    this.name = "ContentNotLocalError";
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
