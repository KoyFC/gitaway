import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { test } from "node:test";
import { findLanInterfaces, getNetworkCidr, getPrivateNetworks, isHostOf } from "#utils/network.js";

function address(address: string, netmask: string, extra: object = {}): NetworkInterfaceInfo {
  return { address, netmask, family: "IPv4", internal: false, mac: "00:00:00:00:00:00", cidr: null, ...extra };
}

test("only the private IPv4 networks of the chosen interface", () => {
  const interfaces = {
    wlan0: [
      address("fe80::1", "ffff:ffff:ffff:ffff::", { family: "IPv6" }),
      address("192.168.1.20", "255.255.255.0"),
      address("203.0.113.5", "255.255.255.0"),
      address("169.254.3.4", "255.255.0.0"),
      // It would reach addresses that are not private
      address("10.1.2.3", "254.0.0.0"),
    ],
    tun0: [address("10.8.0.2", "255.255.255.0")],
    lo: [address("127.0.0.1", "255.0.0.0", { internal: true })],
  };

  assert.deepEqual(getPrivateNetworks("wlan0", interfaces), [{ address: "192.168.1.20", netmask: "255.255.255.0" }]);
  assert.deepEqual(getPrivateNetworks("lo", interfaces), []);
  assert.deepEqual(getPrivateNetworks("eth0", interfaces), []);
});

test("only a device of those networks is in them", () => {
  const networks = [{ address: "192.168.1.20", netmask: "255.255.255.0" }, { address: "172.20.0.1", netmask: "255.255.0.0" }];

  for (const inside of ["192.168.1.1", "192.168.1.254", "172.20.200.3"]) {
    assert.ok(isHostOf(inside, networks), inside);
  }
  for (const outside of ["192.168.2.1", "10.0.0.1", "127.0.0.1", "8.8.8.8", "255.255.255.255", "224.0.0.251",
    "192.168.1.255", "192.168.1.0", "172.20.255.255", ""]) {
    assert.ok(!isHostOf(outside, networks), outside);
  }
});

test("the cards for a console are the physical ones first, and never a VPN of one address", () => {
  const interfaces = {
    lo: [address("127.0.0.1", "255.0.0.0", { internal: true })],
    docker0: [address("172.17.0.1", "255.255.0.0")],
    proton0: [address("10.2.0.2", "255.255.255.255")],
    tun0: [address("10.8.0.2", "255.255.255.254")],
    wlan0: [address("192.168.1.20", "255.255.255.0")],
  };

  const found = findLanInterfaces(interfaces, (name) => name === "wlan0");

  assert.deepEqual(found, [
    { name: "wlan0", network: { address: "192.168.1.20", netmask: "255.255.255.0" } },
    { name: "docker0", network: { address: "172.17.0.1", netmask: "255.255.0.0" } },
  ]);
});

test("the network of an address is written with its prefix", () => {
  assert.equal(getNetworkCidr({ address: "192.168.1.20", netmask: "255.255.255.0" }), "192.168.1.0/24");
  assert.equal(getNetworkCidr({ address: "172.20.5.9", netmask: "255.240.0.0" }), "172.16.0.0/12");
  assert.equal(getNetworkCidr({ address: "10.1.2.3", netmask: "255.0.0.0" }), "10.0.0.0/8");
});
