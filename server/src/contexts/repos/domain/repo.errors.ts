export class RepoNotFoundError extends Error {
  constructor() {
    super("Repo not found");
    this.name = "RepoNotFoundError";
  }
}

export class GitTimeoutError extends Error {
  constructor() {
    super("Git took too long to answer");
    this.name = "GitTimeoutError";
  }
}
