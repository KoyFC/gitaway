import { createSocket } from "node:dgram";
import { findDeviceByTag, getHereTag, TAG_BYTES } from "#contexts/devices/application/lan-secrets.js";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import { isHostOf, type Network } from "#utils/network.js";
import { RateLimiter } from "#utils/rate-limiter.js";

// How a device finds this server on the local network, over UDP. It asks by broadcast, and
// only gets an answer if it shows that it has the key of a device, so that nobody else can
// tell that gitaway is here. Numbers are big-endian.
//
//   query:  "GTWY" 01 01 count 00 | nonce (16) | count x find tag (16)   from 40 to 152 bytes
//   answer: "GTWY" 01 02 port (2) | here tag (16)                        24 bytes
//
// An answer proves nothing by itself: only the TLS handshake that follows does.

export const DISCOVERY_PORT = 8421;
export const DISCOVERY_LIMITS = {
  queriesPerSecond: { perSource: 20, total: 50 },
  // Those that already had an answer, so that a repeated query gets none
  rememberedNonces: 4096,
};

const HEADER = Buffer.from("GTWY\x01\x01", "latin1");
const NONCE_BYTES = 16;
const TAGS_AT = HEADER.length + 2 + NONCE_BYTES;
const MAX_TAGS = 8;

export type Source = { address: string; port: number };

// Returns what says what to answer to a packet, if anything. An answer is always shorter
// than its query, so the server can't be used to send more than it was sent.
export function createResponder(devices: Device[], getNetworks: () => Network[], limits = DISCOVERY_LIMITS) {
  const queries = new RateLimiter(limits.queriesPerSecond);
  const answered = new Set<string>();

  return (packet: Buffer, source: Source, tcpPort: number): Buffer | undefined => {
    const count = packet[HEADER.length] ?? 0;
    if (!packet.subarray(0, HEADER.length).equals(HEADER) || count < 1 || count > MAX_TAGS
      || packet[HEADER.length + 1] !== 0 || packet.length !== TAGS_AT + count * TAG_BYTES) {
      return;
    }
    // Never to a broadcast or multicast address, which are not of a device. Before the limit,
    // so that what is outside the network doesn't use it up.
    if (source.port === 0 || !isHostOf(source.address, getNetworks())) {
      return;
    }
    // Before anything that costs more than reading it
    if (!queries.allow(source.address)) {
      return;
    }
    const nonce = packet.subarray(HEADER.length + 2, TAGS_AT);
    const id = nonce.toString("hex");
    if (answered.has(id)) {
      return;
    }
    const tags = Array.from({ length: count }, (_, i) => packet.subarray(TAGS_AT + i * TAG_BYTES, TAGS_AT + (i + 1) * TAG_BYTES));
    const device = findDeviceByTag(devices, nonce, tags);
    if (!device) {
      return;
    }

    // Only what has a key gets in, so a stranger can't push the others out
    answered.add(id);
    if (answered.size > limits.rememberedNonces) {
      answered.delete(answered.values().next().value!);
    }
    const answer = Buffer.alloc(8);
    answer.write("GTWY\x01\x02", "latin1");
    answer.writeUInt16BE(tcpPort, 6);
    return Buffer.concat([answer, getHereTag(device, nonce, tcpPort)]);
  };
}

// The socket of the discovery. A broadcast only reaches one that is open on every address,
// so what is not from the network of the interface is left to the responder.
export function openDiscovery(
  { host, port }: { host: string; port: number },
  respond: (packet: Buffer, source: Source) => Buffer | undefined,
  listening: () => void,
  failed: (error: NodeJS.ErrnoException) => void,
): () => void {
  const socket = createSocket("udp4");
  socket.on("message", (packet, source) => {
    const answer = respond(packet, source);
    if (answer) {
      // If it can't be sent, the device asks again
      socket.send(answer, source.port, source.address, () => {});
    }
  });
  socket.on("error", failed);
  socket.bind(port, host, listening);

  return () => socket.close();
}
