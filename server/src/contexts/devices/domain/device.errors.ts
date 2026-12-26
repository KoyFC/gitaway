export class InvalidKeyError extends Error {
  constructor() {
    super("Invalid device key");
    this.name = "InvalidKeyError";
  }
}
