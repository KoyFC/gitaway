import { existsSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";

export type Network = { address: string; netmask: string };

export type LanInterface = { name: string; network: Network };

// The private ranges of IPv4, the same ones that the client accepts
const PRIVATE_NETWORKS: Network[] = [
  { address: "10.0.0.0", netmask: "255.0.0.0" },
  { address: "172.16.0.0", netmask: "255.240.0.0" },
  { address: "192.168.0.0", netmask: "255.255.0.0" },
];

function toNumber(address: string): number {
  return address.split(".").reduce((number, part) => number * 256 + Number(part), 0);
}

function isInNetwork(address: string, network: Network): boolean {
  const mask = toNumber(network.netmask);
  return (toNumber(address) & mask) === (toNumber(network.address) & mask);
}

// Whether it is a device of one of those networks. Neither the address of a whole network
// nor its broadcast one is a device.
export function isHostOf(address: string, networks: Network[]): boolean {
  return networks.some((network) => {
    const hostBits = ~toNumber(network.netmask) >>> 0;
    const host = (toNumber(address) & hostBits) >>> 0;
    return isInNetwork(address, network) && host !== 0 && host !== hostBits;
  });
}

// The private IPv4 networks of an interface. One that reaches outside a private range is
// left out, and so are all the others, as those of a VPN or of containers.
export function getPrivateNetworks(name: string, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): Network[] {
  return (interfaces[name] ?? [])
    .filter(({ family, internal, address, netmask }) => family === "IPv4" && !internal
      && PRIVATE_NETWORKS.some((range) => isInNetwork(address, range) && toNumber(netmask) >= toNumber(range.netmask)))
    .map(({ address, netmask }) => ({ address, netmask }));
}

// Whether it is a real card, not a virtual one as of a VPN or of containers
export function isPhysicalCard(name: string): boolean {
  return existsSync(`/sys/class/net/${name}/device`);
}

// The cards that a console could be in, the physical ones first. A network of one or two
// addresses, as the one of a VPN, has no room for a console.
export function findLanInterfaces(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  isPhysical: (name: string) => boolean,
): LanInterface[] {
  const found = Object.keys(interfaces).flatMap((name) => {
    const network = getPrivateNetworks(name, interfaces).find(({ netmask }) => toNumber(netmask) < toNumber("255.255.255.254"));
    return network ? [{ name, network }] : [];
  });
  // The sort is stable, so each group keeps its order
  return found.sort((a, b) => Number(isPhysical(b.name)) - Number(isPhysical(a.name)));
}

// The network of an address, as 192.168.1.0/24
export function getNetworkCidr({ address, netmask }: Network): string {
  const mask = toNumber(netmask);
  const start = (toNumber(address) & mask) >>> 0;
  const prefix = mask.toString(2).replaceAll("0", "").length;
  return `${[24, 16, 8, 0].map((shift) => (start >>> shift) & 255).join(".")}/${prefix}`;
}
