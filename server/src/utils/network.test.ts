import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { test } from "node:test";
import { getPrivateNetworks, isHostOf } from "#utils/network.js";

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
