const WINDOW_MS = 1_000;

// Lets through up to so many things a second, from each source and in total
export class RateLimiter {
  private sources = new Map<string, number>();
  private total = 0;
  private endsAt = 0;

  constructor(private limits: { perSource: number; total: number }, private now: () => number = Date.now) {}

  allow(source: string): boolean {
    const now = this.now();
    if (now >= this.endsAt) {
      this.endsAt = now + WINDOW_MS;
      this.total = 0;
      this.sources.clear();
    }
    const count = this.sources.get(source) ?? 0;
    // Only what passes is remembered, so the memory has the same limit
    if (this.total >= this.limits.total || count >= this.limits.perSource) {
      return false;
    }
    this.total++;
    this.sources.set(source, count + 1);
    return true;
  }
}
