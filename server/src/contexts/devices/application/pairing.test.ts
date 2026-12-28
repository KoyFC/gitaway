import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { createPairingKeys, deriveSecrets, getCommitment } from "#contexts/devices/application/pairing.js";

// Fixed vectors, which the client must also give. The device has the private key 01 x 32 and
// the PC 02 x 32. The values were computed apart from the code that is tested, with node:crypto.
const DEVICE_PRIVATE = Buffer.alloc(32, 1);
const PC_PRIVATE = Buffer.alloc(32, 2);
const DEVICE_NONCE = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
const PC_NONCE = Buffer.from("101112131415161718191a1b1c1d1e1f", "hex");
const DEVICE_PUBLIC = Buffer.from(
  "046ff03b949241ce1dadd43519e6960e0a85b41a69a05c328103aa2bce1594ca163c4f753a55bf01dc53f6c0b0c7eee78b40c6ff7d25a96e2282b989cef71c144a",
  "hex",
);
const PC_PUBLIC = Buffer.from(
  "04550f471003f3df97c3df506ac797f6721fb1a1fb7b8f6f83d224498a65c88e24136093d7012e509a73715cbd0b00a3cc0ff4b5c01b3ffa196ab1fb327036b8e6",
  "hex",
);
const SHARED = Buffer.from("eb459a6b30d70eb4c0ddcd34ea96ed59e8f8d1843c22dd895ab603aa13d9a81d", "hex");
const TRANSCRIPT = Buffer.from("6d4e66648809acdaa2bf08bb0f5048d8a4c121c5743f11c060e39f9489e5dced", "hex");
const COMMITMENT = "bf3f9b18967335ba53defbaf09c8ccf9b3807178325f57b90db6bc61a22b3a7f";
const ROOT = Buffer.from("9c0312cc2754784d95e2ae34864780554633e01be2a4cbe059473d89792815ce", "hex");
const PIN = "122042";
const KEY = "a3e24ac84c25c3c0201030f8057caf42a22900fb9036004682a41a903cc67e42";
const PC_MAC = "302e61885cbfa2daa52093dcacbb60bb0ef757512bc0de358cc5a1d514a3e5f5";
const DEVICE_MAC = "dbf7f190ef0ccab7f79615cfa4d7958852e3104d609f7cb4ffe3df2022dcf26c";

const exchange = {
  shared: SHARED,
  devicePublic: DEVICE_PUBLIC,
  deviceNonce: DEVICE_NONCE,
  pcPublic: PC_PUBLIC,
  pcNonce: PC_NONCE,
};

test("both sides of the ECDH get these points and this secret", () => {
  const device = createPairingKeys(DEVICE_PRIVATE);
  const pc = createPairingKeys(PC_PRIVATE);

  assert.deepEqual(device.publicKey, DEVICE_PUBLIC);
  assert.deepEqual(pc.publicKey, PC_PUBLIC);
  assert.deepEqual(device.getShared(pc.publicKey), SHARED);
  assert.deepEqual(pc.getShared(device.publicKey), SHARED);
});

test("the commitment, PIN, key and MACs of an exchange are these", () => {
  const secrets = deriveSecrets(exchange);

  assert.equal(getCommitment(DEVICE_PUBLIC, DEVICE_NONCE).toString("hex"), COMMITMENT);
  assert.equal(secrets.pin, PIN);
  assert.equal(secrets.key, KEY);
  assert.equal(secrets.getPcMac("Desktop").toString("hex"), PC_MAC);
  assert.equal(secrets.deviceMac.toString("hex"), DEVICE_MAC);
});

// So that the client can also check the step in the middle, which is not given out
test("the key comes from a root made of the secret and the transcript", () => {
  const hmac = (key: Buffer, ...data: (string | Buffer)[]) =>
    createHmac("sha256", key).update(Buffer.concat(data.map((part) => Buffer.from(part)))).digest();

  assert.deepEqual(hmac(SHARED, "gitaway pair v1 root", TRANSCRIPT), ROOT);
  assert.equal(hmac(ROOT, "gitaway pair v1 key").toString("hex"), KEY);
});

test("a PIN keeps its leading zeros", () => {
  const pcNonce = Buffer.from("0000006c1415161718191a1b1c1d1e1f", "hex");

  assert.equal(deriveSecrets({ ...exchange, pcNonce }).pin, "007440");
});

test("what is not a point of the curve gives no secret", () => {
  const keys = createPairingKeys();
  const hybrid = Buffer.from(PC_PUBLIC);
  hybrid[0] = 0x06 + (PC_PUBLIC[64]! & 1);
  const compressed = Buffer.concat([Buffer.from([0x02 + (PC_PUBLIC[64]! & 1)]), PC_PUBLIC.subarray(1, 33)]);
  const offCurve = Buffer.from(PC_PUBLIC);
  offCurve[64]! ^= 1;

  for (const point of [hybrid, compressed, offCurve, Buffer.alloc(65), Buffer.alloc(0), PC_PUBLIC.subarray(0, 64),
    Buffer.concat([PC_PUBLIC, Buffer.alloc(1)]), Buffer.concat([Buffer.from([4]), Buffer.alloc(64)])]) {
    assert.equal(keys.getShared(point), undefined, point.toString("hex"));
  }
});

test("every connection has its own keys and nonce", () => {
  const [first, second] = [createPairingKeys(), createPairingKeys()];

  assert.notDeepEqual(first.publicKey, second.publicKey);
  assert.notDeepEqual(first.nonce, second.nonce);
  assert.equal(first.nonce.length, 16);
  assert.equal(first.getShared(second.publicKey)?.length, 32);
});

test("values of the wrong length are rejected", () => {
  for (const name of Object.keys(exchange) as (keyof typeof exchange)[]) {
    assert.throws(() => deriveSecrets({ ...exchange, [name]: exchange[name].subarray(1) }), /bytes/, name);
  }
  assert.throws(() => getCommitment(DEVICE_PUBLIC.subarray(1), DEVICE_NONCE), /bytes/);
  assert.throws(() => getCommitment(DEVICE_PUBLIC, DEVICE_NONCE.subarray(1)), /bytes/);
  // 96 bytes of name at most, however many characters
  const { getPcMac } = deriveSecrets(exchange);
  assert.equal(getPcMac("é".repeat(48)).length, 32);
  assert.throws(() => getPcMac("é".repeat(49)), /96 bytes/);
});
