import assert from "node:assert/strict";
import { test } from "node:test";
import { FailedAttemptLimiter } from "#contexts/devices/application/failed-attempt.limiter.js";

function fail(limiter: FailedAttemptLimiter, client: string, times: number): number[] {
  return Array.from({ length: times }, () => limiter.recordFailure(client));
}

test("a client has to wait after 10 failures, until its minute ends", () => {
  let now = 0;
  const limiter = new FailedAttemptLimiter(() => now);

  assert.deepEqual(fail(limiter, "a", 11), [...Array(10).fill(0), 60]);
  assert.equal(limiter.recordFailure("b"), 0);

  now = 59_500;
  assert.equal(limiter.recordFailure("a"), 1);
  now = 60_000;
  assert.equal(limiter.recordFailure("a"), 0);
});

test("only the last 1000 clients are remembered", () => {
  const limiter = new FailedAttemptLimiter(() => 0);
  fail(limiter, "first", 10);
  fail(limiter, "second", 10);
  for (let i = 0; i < 999; i++) {
    limiter.recordFailure(`other ${i}`);
  }

  assert.equal(limiter.recordFailure("second"), 60);
  assert.equal(limiter.recordFailure("first"), 0);
});
