export class RepoNotFoundError extends Error {
  constructor() {
    super("Repo not found");
    this.name = "RepoNotFoundError";
  }
}

export class FileNotChangedError extends Error {
  constructor() {
    super("The file has no changes of this kind");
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
