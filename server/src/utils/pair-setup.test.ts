import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "#utils/config.js";
import { applyPairing, type Choice, expandHome, getFirewallHint, getPcName, parsePin } from "#utils/pair-setup.js";

const HASH = "a".repeat(64);
const OLD_HASH = "b".repeat(64);
const choice: Choice = { name: "3ds", keyHash: HASH, write: false, replace: false };

test("a PIN is 6 digits, with or without spaces", () => {
  assert.equal(parsePin("482913"), "482913");
  assert.equal(parsePin(" 482 913 "), "482913");
  assert.equal(parsePin("007440"), "007440");
  for (const text of ["", "48291", "4829134", "48291a", "-48291", "４８２９１３"]) {
    assert.equal(parsePin(text), undefined, text);
  }
});

test("the name of the PC is shortened without cutting a character", () => {
  assert.equal(getPcName("desktop"), "desktop");
  assert.equal(getPcName("de\x00sk\ntop\x7f\x9b"), "desktop");
  assert.equal(getPcName(""), "PC");
  assert.equal(getPcName("\x01"), "PC");
  assert.equal(getPcName("a".repeat(40)), "a".repeat(32));
  // 4 bytes each, so only 24 fit in 96
  assert.equal(getPcName("😀".repeat(40)), "😀".repeat(24));
  assert.equal(getPcName(`a${"€".repeat(40)}`), `a${"€".repeat(31)}`);
});

test("only a ~ on its own is the home folder", () => {
  assert.equal(expandHome("~", "/home/me"), "/home/me");
  assert.equal(expandHome("~/code", "/home/me"), "/home/me/code");
  assert.equal(expandHome("~other/code", "/home/me"), "~other/code");
  assert.equal(expandHome("/srv/~", "/home/me"), "/srv/~");
});

test("the firewall commands open the ports of the server and of pairing", () => {
  const cidr = "192.168.1.0/24";

  assert.equal(getFirewallHint("ufw", cidr, 8421), [
    "sudo ufw allow from 192.168.1.0/24 to any port 8421:8422 proto tcp",
    "sudo ufw allow from 192.168.1.0/24 to any port 8421:8422 proto udp",
  ].join("\n"));
  // Another TCP port does not change the UDP ones
  assert.equal(getFirewallHint("ufw", cidr, 9000), [
    "sudo ufw allow from 192.168.1.0/24 to any port 8422 proto tcp",
    "sudo ufw allow from 192.168.1.0/24 to any port 9000 proto tcp",
    "sudo ufw allow from 192.168.1.0/24 to any port 8421:8422 proto udp",
  ].join("\n"));
  assert.match(
    getFirewallHint("firewalld", cidr, 8421),
    /--zone=<zone> --add-port=8421-8422\/tcp --add-port=8421-8422\/udp\n/,
  );
  assert.match(
    getFirewallHint("firewalld", cidr, 9000),
    /--add-port=8422\/tcp --add-port=9000\/tcp --add-port=8421-8422\/udp\n/,
  );
  assert.equal(
    getFirewallHint(undefined, cidr, 8421),
    "Allow TCP 8421 and 8422 and UDP 8421 and 8422 from 192.168.1.0/24",
  );
});

test("the first pairing adds the folders, the card and the device", () => {
  const { config, name } = applyPairing(
    { roots: [], devices: [] },
    { ...choice, write: true, roots: ["/srv/code"], lan: { interface: "wlan0" } },
  );

  assert.equal(name, "3ds");
  assert.deepEqual(config, {
    roots: ["/srv/code"],
    devices: [{ name: "3ds", keyHash: HASH, write: true }],
    lan: { interface: "wlan0" },
  });
});

test("what the config already has is kept", () => {
  const current = {
    roots: ["/srv/mine"],
    devices: [{ name: "phone", keyHash: OLD_HASH, write: true, note: "mine" }],
    lan: { interface: "eth0", port: 9000 },
    somethingElse: true,
  };

  const { config } = applyPairing(current, { ...choice, roots: ["/srv/code"], lan: { interface: "wlan0" } });

  assert.deepEqual(config, { ...current, devices: [...current.devices, { name: "3ds", keyHash: HASH }] });
  assert.equal(current.devices.length, 1);
});

test("replacing a device changes its key and write, and nothing else of it", () => {
  const current: Config = {
    roots: [],
    devices: [
      { name: "3ds", keyHash: OLD_HASH, write: true, note: "mine" } as Config["devices"][number],
      { name: "phone", keyHash: OLD_HASH },
      { name: "3ds", keyHash: OLD_HASH },
    ],
  };

  const { config, name } = applyPairing(current, { ...choice, replace: true });

  assert.equal(name, "3ds");
  assert.deepEqual(config.devices, [{ name: "3ds", keyHash: HASH, note: "mine" }, { name: "phone", keyHash: OLD_HASH }]);
});

test("a name that was taken in the meantime is not replaced", () => {
  const taken = [{ name: "3ds", keyHash: OLD_HASH }, { name: "3ds-2", keyHash: OLD_HASH }];

  const { config, name } = applyPairing({ roots: [], devices: taken }, choice);

  assert.equal(name, "3ds-3");
  assert.deepEqual(config.devices, [...taken, { name: "3ds-3", keyHash: HASH }]);

  const long = "x".repeat(32);
  const longName = applyPairing({ roots: [], devices: [{ name: long, keyHash: OLD_HASH }] }, { ...choice, name: long }).name;
  assert.equal(longName, `${"x".repeat(30)}-2`);
});

test("a list of repos is kept, and an empty one or false is left out", () => {
  const pair = (write: boolean | string[]) =>
    applyPairing({ roots: [], devices: [] }, { ...choice, write }).config.devices[0]!;

  assert.deepEqual(pair(["/srv/code/app"]).write, ["/srv/code/app"]);
  assert.ok(!("write" in pair([])));
  assert.ok(!("write" in pair(false)));
});
