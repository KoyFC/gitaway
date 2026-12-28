import { createHash, randomBytes } from "node:crypto";

export const CODE_MS = 60_000;
export const SESSION_MS = 12 * 60 * 60_000;
// The oldest one is forgotten past these
export const MAX_CODES = 10;
export const MAX_SESSIONS = 20;

// Who can use the local page. A single use code opens a session. Only their hashes are
// kept, in memory, so restarting the server closes every session.
export class PageAccess {
  // Both by hash, with the time when they end
  private codes = new Map<string, number>();
  private sessions = new Map<string, number>();

  constructor(private now: () => number = Date.now) {}

  createCode(): string {
    return this.add(this.codes, CODE_MS, MAX_CODES);
  }

  // null if the code was never made, was already used or is too old
  openSession(code: string): string | null {
    const hash = getHash(code);
    const end = this.codes.get(hash);
    // Before anything else, so that it can't be used twice
    this.codes.delete(hash);
    if (end === undefined || this.now() >= end) {
      return null;
    }
    return this.add(this.sessions, SESSION_MS, MAX_SESSIONS);
  }

  isSession(token: string): boolean {
    const end = this.sessions.get(getHash(token));
    return end !== undefined && this.now() < end;
  }

  private add(entries: Map<string, number>, duration: number, max: number): string {
    const now = this.now();
    for (const [hash, end] of entries) {
      if (now >= end) {
        entries.delete(hash);
      }
    }
    // A Map keeps the order in which they were added
    while (entries.size >= max) {
      entries.delete(entries.keys().next().value!);
    }
    const secret = randomBytes(32).toString("base64url");
    entries.set(getHash(secret), now + duration);
    return secret;
  }
}

function getHash(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}
