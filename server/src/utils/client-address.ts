import type { IncomingMessage } from "node:http";
import { isIP, isIPv6 } from "node:net";

// Who is asking, to count its failed attempts. X-Forwarded-For is ignored on purpose:
// "tailscale serve --tcp" passes on whatever the client wrote there.
export function getClientAddress(req: IncomingMessage): string {
  const address = (req.socket.remoteAddress ?? "").replace(/^::ffff:(?=\d+\.)/i, "");
  return isIPv6(address) ? getIPv6Network(address) : address;
}

export function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

// A device can change its address within its /64 as often as it wants
function getIPv6Network(address: string): string {
  const [start = "", end] = address.split("::");
  const groups = start === "" ? [] : start.split(":");
  if (end !== undefined) {
    const endGroups = end === "" ? [] : end.split(":");
    while (groups.length + endGroups.length < 8) {
      groups.push("0");
    }
    groups.push(...endGroups);
  }
  return groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":");
}
