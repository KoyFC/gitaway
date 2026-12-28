import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { canWriteSomewhere, type Device } from "#contexts/devices/domain/device.entity.js";
import { PAIRING_NAME_MAX_BYTES, PIN_DIGITS } from "#contexts/devices/application/pairing.js";
import type { Config, LanConfig } from "#utils/config.js";
import { DISCOVERY_PORT } from "#utils/discovery.js";
import { PAIR_PORT, type PairingEnd } from "#utils/pairing-server.js";

// What pairing decides, apart from the terminal of "npm run pair" or the local page that
// ask for it

const PC_NAME_MAX_CHARACTERS = 32;
const DEVICE_NAME_MAX = 32;

export type Firewall = "ufw" | "firewalld";

// How a run of pairing can end
export const END_MESSAGES: Record<PairingEnd["reason"], string> = {
  paired: "Paired",
  attempts: "Too many wrong PINs",
  sessions: "Too many consoles tried to pair",
  timeout: "The time to pair ran out",
  lost: "The console left before saying that it saved the key",
  listen: `Can't listen on port ${PAIR_PORT}`,
  closed: "Cancelled",
};

export type Choice = {
  // Only those that the config did not have
  roots?: string[];
  lan?: LanConfig;
  name: string;
  keyHash: string;
  write: boolean | string[];
  replace: boolean;
};

// Spaces are accepted, as the console shows the PIN in two groups
export function parsePin(text: string): string | undefined {
  const pin = text.replace(/\s/g, "");
  return pin.length === PIN_DIGITS && /^\d+$/.test(pin) ? pin : undefined;
}

// The host name, short enough to be shown by the console and sent to it
export function getPcName(hostname: string): string {
  let name = "";
  let characters = 0;
  // By code points, so that none is cut in half
  for (const character of hostname.replace(/\p{Cc}/gu, "")) {
    if (++characters > PC_NAME_MAX_CHARACTERS || Buffer.byteLength(name + character) > PAIRING_NAME_MAX_BYTES) {
      break;
    }
    name += character;
  }
  return name || "PC";
}

export function expandHome(path: string, home: string): string {
  return path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : path;
}

// The one that is running, if it is a known one
export function findFirewall(): Firewall | undefined {
  const names: Firewall[] = ["ufw", "firewalld"];
  return names.find((name) => spawnSync("systemctl", ["is-active", "--quiet", name]).status === 0);
}

// The commands that open the ports, which the user has to run
export function getFirewallHint(firewall: Firewall | undefined, cidr: string, tcpPort: number): string {
  // The search of the server, not the TCP port, has a fixed UDP one
  const tcp = [...new Set([tcpPort, PAIR_PORT])].sort((a, b) => a - b);
  const udp = [DISCOVERY_PORT, PAIR_PORT];
  // Together if one follows the other
  const ranges = (ports: number[], separator: string) =>
    ports.length === 2 && ports[1] === ports[0]! + 1 ? [ports.join(separator)] : ports.map(String);

  if (firewall === "ufw") {
    return [["tcp", tcp] as const, ["udp", udp] as const]
      .flatMap(([protocol, ports]) => ranges(ports, ":").map((port) => `sudo ufw allow from ${cidr} to any port ${port} proto ${protocol}`))
      .join("\n");
  }
  if (firewall === "firewalld") {
    const ports = [
      ...ranges(tcp, "-").map((port) => `--add-port=${port}/tcp`),
      ...ranges(udp, "-").map((port) => `--add-port=${port}/udp`),
    ];
    return [
      "firewall-cmd --get-active-zones   # shows the zone of the card",
      `sudo firewall-cmd --permanent --zone=<zone> ${ports.join(" ")}`,
      "sudo firewall-cmd --reload",
    ].join("\n");
  }
  return `Allow TCP ${tcp.join(" and ")} and UDP ${udp.join(" and ")} from ${cidr}`;
}

// The first of name, name-2, name-3... that no device has
function getFreeName(devices: Device[], name: string): string {
  let free = name;
  for (let i = 2; devices.some((device) => device.name === free); i++) {
    const suffix = `-${i}`;
    free = `${name.slice(0, DEVICE_NAME_MAX - suffix.length)}${suffix}`;
  }
  return free;
}

// The config with the new device, and the name that it got. It is read again just before this,
// so it can have changes that were made while pairing, which are kept.
export function applyPairing(current: Config, choice: Choice): { config: Config; name: string } {
  const { roots, lan, keyHash, write, replace } = choice;
  const at = current.devices.findIndex((device) => device.name === choice.name);
  // Without the agreement of the user, no key is replaced
  const name = replace ? choice.name : getFreeName(current.devices, choice.name);
  const { write: _, ...old } = current.devices[at] ?? {};
  const device: Device = { ...(replace && old), name, keyHash, write };
  // Without the field, rather than with false or an empty list
  if (!canWriteSomewhere(device)) {
    delete device.write;
  }
  const devices = [...current.devices];
  if (replace && at >= 0) {
    devices[at] = device;
  } else {
    devices.push(device);
  }

  return {
    name,
    config: {
      ...current,
      roots: current.roots.length === 0 && roots ? roots : current.roots,
      // Any other with that name had its key replaced too
      devices: devices.filter((other) => other === device || other.name !== name),
      ...(!current.lan && lan && { lan }),
    },
  };
}
