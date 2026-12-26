import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { getClientAddress } from "#utils/client-address.js";

function addressOf(remoteAddress: string, headers: Record<string, string> = {}): string {
  return getClientAddress({ socket: { remoteAddress }, headers } as unknown as IncomingMessage);
}

test("the address is the one of the connection, whatever the headers say", () => {
  assert.equal(addressOf("192.168.1.20"), "192.168.1.20");
  assert.equal(addressOf("::ffff:192.168.1.20"), "192.168.1.20");
  assert.equal(addressOf("127.0.0.1", { "x-forwarded-for": "203.0.113.7" }), "127.0.0.1");
});

test("IPv6 addresses of the same /64 are the same client", () => {
  const client = addressOf("2001:db8::1");

  assert.equal(client, "2001:db8:0:0");
  assert.equal(addressOf("2001:0db8:0:0:ffff::9"), client);
  assert.notEqual(addressOf("2001:db8:0:1::1"), client);
});
