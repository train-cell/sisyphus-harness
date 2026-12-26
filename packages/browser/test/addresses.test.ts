/**
 * The one list of addresses that nothing of a page may reach (`src/policy.ts`), as pure decisions about what a name resolved to. The
 * resolver of the system writes an address in more than one way, and some addresses carry another one inside.
 */
import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { decide, decideAddress, NOTHING_ALLOWED } from "../src/policy.ts";

const EVERYTHING = { loopback: true, privateNetworks: true };
const NOBODY = {};

/** Refused also for a project that has opened both kinds. */
const never: readonly (readonly [address: string, why: string])[] = [
  ["0.0.0.0", "unspecified"],
  ["0.1.2.3", "unspecified"],
  ["::", "unspecified"],
  ["169.254.169.254", "link-local"],
  ["::ffff:169.254.169.254", "link-local"],
  ["fe80::1", "link-local"],
  ["fe80::1%en0", "link-local"],
  ["224.0.0.1", "reserved"],
  ["255.255.255.255", "reserved"],
  // Networks for tests, documents and the inside of a provider.
  ["192.0.0.8", "reserved"],
  ["192.0.2.1", "reserved"],
  ["198.18.0.1", "reserved"],
  ["198.19.255.254", "reserved"],
  ["198.51.100.7", "reserved"],
  ["203.0.113.7", "reserved"],
  ["192.88.99.1", "reserved"],
  ["168.63.129.16", "reserved"],
  ["2001:db8::1", "reserved"],
  ["3fff::1", "reserved"],
  ["100::1", "reserved"],
  ["ff02::1", "reserved"],
  // Another address inside: IPv4-compatible, translated, 6to4, Teredo, NAT64.
  ["::127.0.0.1", "reserved"],
  ["::8.8.8.8", "reserved"],
  ["::ffff:0:127.0.0.1", "reserved"],
  ["2002:7f00:1::1", "reserved"],
  ["2002:808:808::1", "reserved"],
  ["2001:0:4136:e378:8000:63bf:80ff:fffe", "reserved"],
  ["64:ff9b::169.254.169.254", "link-local"],
  ["64:ff9b:1::1", "reserved"],
  ["not an address", "not a written address"],
  ["127.1", "not a written address"],
];

/** Refused unless the project has opened the kind. */
const unlessOpened: readonly (readonly [address: string, why: string])[] = [
  ["127.0.0.1", "loopback"],
  ["127.255.255.254", "loopback"],
  ["::1", "loopback"],
  ["::ffff:127.0.0.1", "loopback"],
  ["::ffff:7f00:1", "loopback"],
  ["64:ff9b::127.0.0.1", "loopback"],
  ["10.0.0.1", "private"],
  ["172.16.0.1", "private"],
  ["172.31.255.254", "private"],
  ["192.168.1.1", "private"],
  ["100.64.0.1", "private"],
  ["::ffff:192.168.1.1", "private"],
  ["64:ff9b::10.0.0.1", "private"],
  ["fc00::1", "private"],
  ["fd00:ec2::254", "private"],
  ["fec0::1", "private"],
];

const reasonOf = (address: string, allowed = NOTHING_ALLOWED): string | null => {
  const answer = decideAddress(address, allowed, NOBODY);
  return answer.allowed ? null : answer.reason;
};

describe("an address that a name resolved to", () => {
  it.each(never)("%s is never reached (%s)", (address, why) => {
    expect(reasonOf(address, EVERYTHING)).toContain(why);
    expect(reasonOf(address)).toContain(why);
  });

  it.each(unlessOpened)(
    "%s is reached only when the project opens its kind (%s)",
    (address, why) => {
      expect(reasonOf(address)).toContain(why);
      expect(reasonOf(address, EVERYTHING)).toBeNull();
    },
  );

  it.each(["93.184.216.34", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8"])(
    "%s is outside, so it is reached",
    (address) => {
      expect(reasonOf(address)).toBeNull();
    },
  );
});

describe("the addresses of this computer itself", () => {
  const card = (address: string, netmask: string, cidr: string): NetworkInterfaceInfo => ({
    ...{ address, netmask, cidr, mac: "00:00:00:00:00:00", internal: false },
    ...(address.includes(":") ? { family: "IPv6", scopeid: 0 } : { family: "IPv4" }),
  });
  const here = {
    en0: [
      card("93.184.216.34", "255.255.255.0", "93.184.216.34/24"),
      card("2606:4700:1:2::9", "ffff:ffff:ffff:ffff::", "2606:4700:1:2::9/64"),
    ],
  };

  it("a public address of this computer counts as this computer", () => {
    for (const address of ["93.184.216.34", "2606:4700:1:2::9", "::ffff:93.184.216.34"]) {
      expect(decideAddress(address, NOTHING_ALLOWED, here)).toMatchObject({ allowed: false });
      expect(decideAddress(address, { loopback: true, privateNetworks: false }, here)).toEqual({
        allowed: true,
      });
    }
  });

  it("a public address of the same network counts as a neighbour", () => {
    for (const address of ["93.184.216.99", "2606:4700:1:2::77"]) {
      expect(decideAddress(address, NOTHING_ALLOWED, here)).toMatchObject({ allowed: false });
      expect(decideAddress(address, { loopback: false, privateNetworks: true }, here)).toEqual({
        allowed: true,
      });
    }
    expect(decideAddress("2606:4700:1:3::77", NOTHING_ALLOWED, here)).toEqual({ allowed: true });
  });
});

describe("the same address in other words", () => {
  it.each([
    ["http://2130706433/", "loopback"],
    ["http://0x7f000001/", "loopback"],
    ["http://0177.0.0.1/", "loopback"],
    ["http://127.1/", "loopback"],
    ["http://127.0.0.1./", "loopback"],
    ["http://localhost./", "loopback"],
    ["http://LOCALHOST/", "loopback"],
    ["http://app.localhost./", "loopback"],
    ["http://printer.local./", "private"],
    ["http://0/", "unspecified"],
    ["http://[::ffff:7f00:1]/", "loopback"],
    ["http://[::127.0.0.1]/", "reserved"],
    ["http://[64:ff9b::7f00:1]/", "loopback"],
    ["http://①②⑦.⓪.⓪.①/", "loopback"],
  ])("%s is refused (%s)", (url, why) => {
    const answer = decide(url, NOTHING_ALLOWED);
    expect(answer.allowed ? "" : answer.reason).toContain(why);
  });

  it("a Greek name is a name like every other one", () => {
    expect(decide("https://παράδειγμα.δοκιμή/", NOTHING_ALLOWED)).toEqual({ allowed: true });
  });
});
