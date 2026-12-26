export class GitTimeoutError extends Error {
  constructor() {
    super("Git took too long to answer");
    this.name = "GitTimeoutError";
  }
}
