const WINDOW_MS = 60_000;
const MAX_FAILURES = 10;
// Someone with many addresses must not be able to fill the memory
const MAX_CLIENTS = 1000;

type Attempts = { failures: number; endsAt: number };

// Counts the wrong keys of each client. Keys are random, so guessing one is already
// impossible: this only makes trying cheap to reject and easy to notice.
export class FailedAttemptLimiter {
  private clients = new Map<string, Attempts>();

  constructor(private now: () => number = Date.now) {}

  // Returns the seconds the client has to wait, or 0 if it can keep trying
  recordFailure(client: string): number {
    const now = this.now();
    let attempts = this.clients.get(client);

    if (!attempts || attempts.endsAt <= now) {
      attempts = { failures: 0, endsAt: now + WINDOW_MS };
      // Deleted first so that it goes to the end: a Map keeps the insertion order
      this.clients.delete(client);
      this.removeOldest();
      this.clients.set(client, attempts);
    }
    if (attempts.failures >= MAX_FAILURES) {
      return Math.ceil((attempts.endsAt - now) / 1000);
    }

    attempts.failures++;
    return 0;
  }

  private removeOldest(): void {
    const oldest = this.clients.keys().next();
    if (this.clients.size >= MAX_CLIENTS && !oldest.done) {
      this.clients.delete(oldest.value);
    }
  }
}
