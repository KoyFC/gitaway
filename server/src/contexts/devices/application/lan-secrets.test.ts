import assert from "node:assert/strict";
import { test } from "node:test";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { derivePsk, derivePskIdentity, findPsk } from "#contexts/devices/application/lan-secrets.js";

// Fixed vectors, which the client must also give. With H = SHA-256(key), its 32 bytes, and
// HMAC-SHA256 keyed with H:
//   PSK      = HMAC(H, "gitaway lan v1 psk")
//   identity = hex(nonce) + hex(HMAC(H, "gitaway lan v1 identity" + nonce)[0..16])
export const KEY = "gitaway-test-key-of-the-lan-vectors-0000000";
export const NONCE = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
const KEY_HASH = hashDeviceKey(KEY);
const PSK = "d6a7ce2e5dccb0a86146f64662a7281b3d1bb846ef76360cc39bce303c12d8f3";
const IDENTITY = "000102030405060708090a0b0c0d0e0fc687550d2872fc92abce4890d6759e95";

test("the secrets of a key are these", () => {
  const keyHash = Buffer.from(KEY_HASH, "hex");

  assert.equal(KEY_HASH, "1c3748be8ba512c8c950e38f2a8237fff85f1b15caf2590a3fd2019711ecb9a7");
  assert.equal(derivePsk(keyHash).toString("hex"), PSK);
  assert.equal(derivePskIdentity(keyHash, NONCE), IDENTITY);
});

test("an unknown identity gets a random PSK", () => {
  const devices = [
    { name: "other", keyHash: hashDeviceKey("other") },
    { name: "3ds", keyHash: KEY_HASH },
  ];

  const known = findPsk(devices, IDENTITY);
  assert.equal(known.device, devices[1]);
  assert.equal(known.psk.toString("hex"), PSK);
  for (const identity of ["", "x".repeat(64), IDENTITY.toUpperCase(), `${IDENTITY.slice(0, 63)}0`, `${IDENTITY}0`]) {
    const unknown = findPsk(devices, identity);
    assert.equal(unknown.device, undefined, identity);
    assert.equal(unknown.psk.length, 32);
    assert.notDeepEqual(unknown.psk, findPsk(devices, identity).psk);
  }
});
