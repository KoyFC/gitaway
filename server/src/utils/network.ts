import type { NetworkInterfaceInfo } from "node:os";

export type Network = { address: string; netmask: string };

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
