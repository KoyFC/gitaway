import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CODE_MS, MAX_CODES, MAX_SESSIONS, PageAccess, SESSION_MS,
} from "#contexts/setup/application/page-access.js";

test("a code opens one session, once", () => {
  const access = new PageAccess();
  const code = access.createCode();
  const token = access.openSession(code)!;

  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(access.openSession(code), null);
  assert.equal(access.openSession("invented"), null);
  assert.equal(access.isSession(token), true);
  // Neither one is the other
  assert.equal(access.isSession(access.createCode()), false);
  assert.equal(access.openSession(token), null);
});

test("codes and sessions end", () => {
  let now = 1_000;
  const access = new PageAccess(() => now);
  const [inTime, late] = [access.createCode(), access.createCode()];

  now += CODE_MS - 1;
  const token = access.openSession(inTime)!;
  now += 1;
  assert.equal(access.openSession(late), null);
  // Also when asked again with the clock back
  now -= 1;
  assert.equal(access.openSession(late), null);

  now += SESSION_MS - 1;
  assert.equal(access.isSession(token), true);
  now += 1;
  assert.equal(access.isSession(token), false);
});

test("only the newest codes and sessions are kept", () => {
  const access = new PageAccess();
  const codes = Array.from({ length: MAX_CODES + 1 }, () => access.createCode());
  assert.equal(access.openSession(codes[0]!), null);
  assert.notEqual(access.openSession(codes[1]!), null);

  const tokens = Array.from({ length: MAX_SESSIONS + 1 }, () => access.openSession(access.createCode())!);
  assert.equal(access.isSession(tokens[0]!), false);
  assert.equal(tokens.slice(1).every((token) => access.isSession(token)), true);
});
