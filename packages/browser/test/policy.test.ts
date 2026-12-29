/**
 * The address policy of the browser, as pure decisions: which addresses a page may reach. Each refusal is one case. Nothing here
 * opens a connection; the browser tests show that the same decisions hold inside a real page.
 */
import { describe, expect, it } from "vitest";
import { decide, decideName, NOTHING_ALLOWED } from "../src/policy.ts";

describe("refusals of the address policy", () => {
  const refused: [string, string][] = [
    ["http://127.0.0.1:8080/", "loopback"],
    ["http://localhost:8080/", "loopback"],
    ["http://app.localhost/", "loopback"],
    ["http://[::1]/", "loopback"],
    ["http://[::ffff:127.0.0.1]/", "loopback"],
    ["http://10.1.2.3/", "private"],
    ["http://172.16.0.1/", "private"],
    ["http://192.168.1.1/", "private"],
    ["http://169.254.169.254/latest/meta-data/", "link-local"],
    ["http://0.0.0.0/", "unspecified"],
    ["http://[fe80::1]/", "link-local"],
    ["http://[fc00::1]/", "private"],
    ["http://printer.local/", "private"],
    // The same names with the dot at their end, which names the same host (a trailing dot is one more way to write it).
    ["http://localhost./", "loopback"],
    ["http://localhost../", "loopback"],
    ["http://LOCALHOST.../", "loopback"],
    ["http://app.localhost./", "loopback"],
    ["http://printer.local./", "private"],
    // Other spellings of this computer: the address that the URL writes is the one that is judged.
    ["http://127.1/", "loopback"],
    ["http://2130706433/", "loopback"],
    ["http://0x7f.1/", "loopback"],
    ["http://[0:0:0:0:0:0:0:1]/", "loopback"],
    ["http://[::ffff:7f00:1]/", "loopback"],
    ["http://someone@example.com/", "credentials"],
    ["http://:pw@example.com/", "credentials"],
    ["file:///etc/hosts", "scheme"],
    ["data:text/html,<p>x</p>", "scheme"],
    ["javascript:alert(1)", "scheme"],
    ["ftp://example.com/", "scheme"],
    ["blob:https://example.com/0000", "scheme"],
  ];

  for (const [url, why] of refused) {
    it(`refuses ${url} by default (${why})`, () => {
      const answer = decide(url, NOTHING_ALLOWED);
      expect(answer.allowed).toBe(false);
      if (!answer.allowed) expect(answer.reason).toContain(why);
    });
  }

  it("refuses a loopback address that a project did not allow, even with the other kinds allowed", () => {
    const answer = decide("http://127.0.0.1/", { loopback: false, privateNetworks: true });
    expect(answer.allowed).toBe(false);
  });

  it("refuses a private address that a project did not allow, even with loopback allowed", () => {
    const answer = decide("http://10.0.0.5/", { loopback: true, privateNetworks: false });
    expect(answer.allowed).toBe(false);
  });
});

describe("what is allowed", () => {
  it("allows a public address by its number", () => {
    expect(decide("https://93.184.216.34/", NOTHING_ALLOWED)).toEqual({ allowed: true });
  });

  it("allows about:blank, which loads nothing", () => {
    expect(decide("about:blank", NOTHING_ALLOWED)).toEqual({ allowed: true });
  });

  it("allows loopback once the project allows it", () => {
    expect(decide("http://127.0.0.1:4000/", { loopback: true, privateNetworks: false })).toEqual({
      allowed: true,
    });
    expect(decide("http://localhost:4000/", { loopback: true, privateNetworks: false })).toEqual({
      allowed: true,
    });
  });

  it("allows a private address once the project allows private networks", () => {
    expect(decide("http://192.168.1.20/", { loopback: false, privateNetworks: true })).toEqual({
      allowed: true,
    });
  });

  it("allows a name that is not a number, and leaves its address to the check at connect time", () => {
    expect(decide("https://example.com/path?q=1", NOTHING_ALLOWED)).toEqual({ allowed: true });
  });

  it("refuses text that is not an address", () => {
    const answer = decide("not a url", NOTHING_ALLOWED);
    expect(answer.allowed).toBe(false);
  });
});

describe("a name that only a proxy can look up", () => {
  it.each([
    "shop.example.com",
    "a.b.example",
    "xn--mxa.gr",
    "my_site.example.com",
    "1.example.com",
  ])("may be one of the internet: %s", (host) =>
    expect(decideName(host)).toEqual({ allowed: true }),
  );

  it.each([
    ...["wiki", "", "a..b.com", ".example.com", "-a.example.com", "a.example.123"],
    ...["db.internal", "nas.home.arpa", "1.0.0.127.in-addr.arpa", "x.LAN", "x.corp", "x.onion"],
    ...["printer.local", "app.localhost", "x.test", "x.invalid", "x.localdomain"],
    ...[`${"a".repeat(64)}.example.com`, `${"a.".repeat(130)}com`],
  ])("may lead to an inside, or is no name: %s", (host) => {
    expect(decideName(host)).toMatchObject({ allowed: false });
  });
});
