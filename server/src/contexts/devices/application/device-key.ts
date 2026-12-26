import { createHash, randomBytes } from "node:crypto";

export function generateDeviceKey(): string {
  return randomBytes(32).toString("base64url");
}

// A fast hash is enough here: the keys are random, so they can't be guessed like a password
export function hashDeviceKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}
