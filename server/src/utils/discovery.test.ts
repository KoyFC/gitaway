import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { createResponder, DISCOVERY_LIMITS } from "#utils/discovery.js";

// Fixed vectors, which the client must also give. Same key and nonce as in the ones of
// lan-secrets.test.ts, and port 8421. With H = SHA-256(key) and HMAC-SHA256 keyed with H:
//   find tag = HMAC(H, "gitaway lan v1 find" + nonce)[0..16]
//   here tag = HMAC(H, "gitaway lan v1 here" + nonce + port in 2 bytes)[0..16]
const KEY = "gitaway-test-key-of-the-lan-vectors-0000000";
const NONCE = "000102030405060708090a0b0c0d0e0f";
const FIND_TAG = "6823e0732c7c2cc93d8d79c9ed6e4fd0";
const HERE_TAG = "246b23ea61e0d99941a1d2e8f3817e8e";
// "GTWY", version 1, query, 1 tag, 0, nonce, tag
const QUERY = `47545759` + `01010100` + NONCE + FIND_TAG;
// "GTWY", version 1, answer, port, tag
const ANSWER = `47545759` + `0102` + `20e5` + HERE_TAG;

const DEVICES = [
  { name: "other", keyHash: hashDeviceKey("other") },
  { name: "3ds", keyHash: hashDeviceKey(KEY) },
];
const NETWORKS = [{ address: "192.168.1.20", netmask: "255.255.255.0" }];
const SOURCE = { address: "192.168.1.30", port: 50_000 };

function respondTo(query: string | Buffer, source = SOURCE): string | undefined {
  const respond = createResponder(DEVICES, () => NETWORKS);
  return respond(typeof query === "string" ? Buffer.from(query, "hex") : query, source, 8421)?.toString("hex");
}

function makeQuery(keys: string[], nonce = randomBytes(16)): Buffer {
  const tags = keys.map((key) => createHmac("sha256", Buffer.from(hashDeviceKey(key), "hex"))
    .update("gitaway lan v1 find").update(nonce).digest().subarray(0, 16));
  return Buffer.concat([Buffer.from("GTWY\x01\x01", "latin1"), Buffer.from([keys.length, 0]), nonce, ...tags]);
}

test("the query of the vectors gets the answer of the vectors", () => {
  assert.equal(makeQuery([KEY], Buffer.from(NONCE, "hex")).toString("hex"), QUERY);
  assert.equal(respondTo(QUERY), ANSWER);
});

test("one of up to 8 keys is enough, and there is one answer, shorter than the query", () => {
  for (const keys of [[KEY], ["a", KEY, "other"], ["a", "b", "c", "d", "e", "f", "g", KEY]]) {
    const query = makeQuery(keys);
    const answer = respondTo(query);
    assert.equal(answer?.length, 48);
    assert.ok(answer.length / 2 < query.length);
  }
  assert.equal(respondTo(makeQuery(["a", "b"])), undefined);
});

test("packets that are not exactly a query get nothing", () => {
  const query = Buffer.from(QUERY, "hex");
  const changed = (at: number, value: number) => {
    const copy = Buffer.from(query);
    copy[at] = value;
    return copy;
  };
  const packets = [Buffer.alloc(0), query.subarray(0, 8), query.subarray(0, 39), Buffer.concat([query, Buffer.alloc(1)]),
    changed(0, 0), changed(4, 2), changed(5, 2), changed(6, 0), changed(6, 2), changed(7, 1), changed(39, 0),
    makeQuery(["a", "b", "c", "d", "e", "f", "g", "h", KEY]), randomBytes(40), Buffer.from(ANSWER, "hex")];

  for (const packet of packets) {
    assert.equal(respondTo(packet), undefined, packet.toString("hex"));
  }
});

test("only a device of the network is answered, never a broadcast or multicast address", () => {
  for (const address of ["192.168.2.30", "10.0.0.1", "8.8.8.8", "192.168.1.255", "192.168.1.0", "255.255.255.255",
    "224.0.0.1"]) {
    assert.equal(respondTo(QUERY, { address, port: 50_000 }), undefined, address);
  }
  assert.equal(respondTo(QUERY, { ...SOURCE, port: 0 }), undefined);
});

test("a repeated query gets nothing, while it is remembered", () => {
  const limits = { queriesPerSecond: { perSource: 100, total: 100 }, rememberedNonces: 2 };
  const respond = createResponder(DEVICES, () => NETWORKS, limits);
  const answers = (query: Buffer) => respond(query, SOURCE, 8421) !== undefined;
  const [first, second, third] = [makeQuery([KEY]), makeQuery([KEY]), makeQuery([KEY])];

  assert.deepEqual([first, first, second, third].map(answers), [true, false, true, true]);
  assert.deepEqual([third, second, first].map(answers), [false, false, true]);
});

test("the queries of each second have a limit, by address and in total", () => {
  const limits = { ...DISCOVERY_LIMITS, queriesPerSecond: { perSource: 2, total: 3 } };
  const respond = createResponder(DEVICES, () => NETWORKS, limits);
  const answers = (address: string) => respond(makeQuery([KEY]), { address, port: 1000 }, 8421) !== undefined;

  assert.deepEqual(["192.168.1.2", "192.168.1.2", "192.168.1.2", "192.168.1.3", "192.168.1.4"].map(answers),
    [true, true, false, true, false]);
});
