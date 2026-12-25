/**
 * The address of the home-network listener is chosen from a list of interfaces (`os.networkInterfaces()`). The lists here are recorded
 * from machines of the kinds that the rules are about, so that each refusal is tested with the same input every time.
 */
import { describe, expect, it } from "vitest";
import { chooseHomeAddress, HomeAddressError, type Interfaces } from "../src/home-address.ts";

const lan = (address: string, family: "IPv4" | "IPv6" = "IPv4", internal = false) => ({
  address,
  family,
  internal,
});

/** A laptop on a home network, with a VPN that has a private address of its own. */
const laptop: Interfaces = {
  lo0: [lan("127.0.0.1", "IPv4", true), lan("::1", "IPv6", true)],
  en0: [lan("192.168.1.20"), lan("fe80::1c2d", "IPv6")],
  utun3: [lan("10.8.0.2")],
  en1: [lan("172.20.3.4")],
  ipsec0: [lan("10.44.0.9")],
  en2: [lan("8.8.8.8")],
  en3: [lan("169.254.10.2")],
};

/** Refused by code: the code is the reason, and the message is only for a person. */
function refusedWith(requested: string, interfaces: Interfaces = laptop): string {
  try {
    chooseHomeAddress(requested, interfaces);
  } catch (error) {
    if (error instanceof HomeAddressError) return error.code;
    throw error;
  }
  throw new Error(`${requested} was taken, and it should be refused`);
}

describe("the address of the home network", () => {
  it("takes a private address of the house, with the interface that has it", () => {
    expect(chooseHomeAddress("192.168.1.20", laptop)).toEqual({
      address: "192.168.1.20",
      name: "en0",
    });
  });

  it("takes each of the three private ranges, the 172.16 range only from 16 to 31", () => {
    const ranges: Interfaces = {
      en4: [lan("10.0.0.5")],
      en5: [lan("172.16.0.1")],
      en6: [lan("172.31.255.1")],
    };
    expect(chooseHomeAddress("10.0.0.5", ranges).name).toBe("en4");
    expect(chooseHomeAddress("172.16.0.1", ranges).name).toBe("en5");
    expect(chooseHomeAddress("172.31.255.1", ranges).name).toBe("en6");
    expect(refusedWith("172.32.0.1", ranges)).toBe("ERR_HOME_PUBLIC");
    expect(refusedWith("172.15.0.1", ranges)).toBe("ERR_HOME_PUBLIC");
  });

  it("takes the home interface when a private address is also on a tunnel", () => {
    const both: Interfaces = { utun2: [lan("192.168.1.20")], en0: [lan("192.168.1.20")] };
    expect(chooseHomeAddress("192.168.1.20", both).name).toBe("en0");
  });

  it("refuses the wildcard address", () => {
    expect(refusedWith("0.0.0.0")).toBe("ERR_HOME_WILDCARD");
  });

  it("refuses the loopback address, which the local page already has", () => {
    expect(refusedWith("127.0.0.1")).toBe("ERR_HOME_LOOPBACK");
  });

  it("refuses a link-local address", () => {
    expect(refusedWith("169.254.10.2")).toBe("ERR_HOME_LINK_LOCAL");
  });

  it("refuses a public address, even when it is on this computer", () => {
    expect(refusedWith("8.8.8.8")).toBe("ERR_HOME_PUBLIC");
  });

  it("refuses an address that is not on this computer", () => {
    expect(refusedWith("192.168.9.9")).toBe("ERR_HOME_NOT_HERE");
    expect(refusedWith("10.99.99.99")).toBe("ERR_HOME_NOT_HERE");
  });

  it("refuses a private address that only a VPN or a tunnel has", () => {
    expect(refusedWith("10.8.0.2")).toBe("ERR_HOME_VPN");
    expect(refusedWith("10.44.0.9")).toBe("ERR_HOME_VPN");
  });

  it("refuses what is not an IPv4 address, with its own code", () => {
    for (const text of [
      "",
      "192.168.1",
      "192.168.1.300",
      "example.local",
      "fe80::1c2d",
      "192.168.1.20/24",
    ])
      expect(refusedWith(text)).toBe("ERR_HOME_FORM");
  });

  it("gives every refusal its own code", () => {
    const codes = [
      "0.0.0.0",
      "127.0.0.1",
      "169.254.10.2",
      "8.8.8.8",
      "192.168.9.9",
      "10.8.0.2",
      "not-an-address",
    ].map((text) => refusedWith(text));
    expect(new Set(codes).size).toBe(codes.length);
  });
});
