import { resolve } from "node:path";

export type Device = {
  name: string;
  // SHA-256 of the device key, in hex. The key itself is never stored.
  keyHash: string;
  // In every repo if true, or only in the ones in the list, as absolute paths.
  // Without it, or with an empty list, the device can only read.
  write?: boolean | string[];
}

export function canWriteIn({ write }: Device, repoPath: string): boolean {
  return write === true || (Array.isArray(write) && write.some((path) => resolve(path) === resolve(repoPath)));
}

export function canWriteSomewhere({ write }: Device): boolean {
  return write === true || (Array.isArray(write) && write.length > 0);
}
