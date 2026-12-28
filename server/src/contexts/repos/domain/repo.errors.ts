// The name of each error is the one of its class
class NamedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class RepoNotFoundError extends NamedError {
  constructor() { super("Repo not found"); }
}

export class RepoReadOnlyError extends NamedError {
  constructor() { super("This device can't commit in this repo"); }
}

export class FileNotChangedError extends NamedError {
  constructor() { super("The file has no changes"); }
}

export class UnsupportedFileNameError extends NamedError {
  constructor() { super("Only files with UTF-8 names can be read"); }
}

export class CommitNotFoundError extends NamedError {
  constructor() { super("Commit not found"); }
}

export class FileNotInCommitError extends NamedError {
  constructor() { super("The commit does not change this file"); }
}

// As in a partial clone, where git only downloads some files
export class ContentNotLocalError extends NamedError {
  constructor() { super("The content of this file is not on the PC"); }
}

export class GitTimeoutError extends NamedError {
  constructor() { super("Git took too long to answer"); }
}

export type WriteErrorCode = "nothing-to-commit" | "missing-identity" | "repo-busy" | "content-changed" | "has-hooks"
  | "filtered-file" | "signing-failed" | "in-progress" | "conflicts" | "detached-head" | "only-copy"
  | "too-many-files" | "not-supported" | "cancelled" | "git-failed";

// Why a file can't be committed, or a repo was not changed. The message is shown to the user.
export class RepoWriteError extends NamedError {
  constructor(readonly code: WriteErrorCode, message: string) { super(message); }
}
