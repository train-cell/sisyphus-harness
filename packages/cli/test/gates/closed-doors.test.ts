/**
 * Nothing of this program listens to another computer unless its person has named one private address (plan §18 G:M7#2, Appendix C "Network
 * Binding"). The programs are the real ones, and the system says where they listen.
 * Not tried here: a computer whose private address changes while the phone page is open. A listener is bound to the one address that was looked
 * at, so the system gives it nothing that comes to another one.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { chooseHomeAddress } from "../../../bff/src/home-address.ts";
import { testCertificate } from "../../../bff/test/support/home.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { PROGRAM, startGatewayProcess } from "../support/gateway-process.ts";
import { startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 120_000 });
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Γεια σου."))]);
});
afterAll(async () => {
  await stopPages();
  await shop.close();
  await closeReplays();
});

/** Where these programs of ours take connections or packets from the network, as the system tells it: `127.0.0.1:7420`. */
function doorsOf(...pids: readonly (number | undefined)[]): string[] {
  const words = ["-nP", "-a", "-p", pids.join(","), "-i", "-Fn"];
  const { stdout } = spawnSync("/usr/sbin/lsof", words, { encoding: "utf8" });
  const ends = stdout.split("\n").flatMap((line) => (line.startsWith("n") ? [line.slice(1)] : []));
  // `from->to` is a connection that this program has with somebody, and no door.
  return [...new Set(ends.filter((end) => !end.includes("->")))].sort();
}

const isHere = (door: string) => /^(?:127\.0\.0\.1|\[::1\]):\d+$/u.test(door);

/** A private address of this computer that the phone page may take, or null on a computer that has none. */
function privateAddress(): string | null {
  const all = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
  for (const { address } of all)
    try {
      return chooseHomeAddress(address, networkInterfaces()).address;
    } catch {
      // intentionally ignored: this one is refused by the rules, which have a test of their own, so the next one is tried
    }
  return null;
}

it("the page, the local API and the webhooks listen to this computer alone", async () => {
  for (const flag of ["gateway.api", "gateway.webhooks"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit, flag).toBe(0);
  const page = await startPage(shop);
  const gateway = await startGatewayProcess(shop, {});
  const doors = doorsOf(page.child.pid, gateway.pid, shop.at.kernel.child.pid);
  // The page has one door, and the API and the webhooks have one on each of the two names of this computer.
  expect(doors).toHaveLength(5);
  expect(doors.filter((door) => !isHere(door))).toEqual([]);
});

it("the local API alone opens no door for webhooks, and webhooks alone none for the local API", async () => {
  const flags = ["gateway.api", "gateway.webhooks"] as const;
  for (const alone of flags) {
    for (const flag of flags) {
      const { exit } = await shop.cli(["flags", "set", flag, flag === alone ? "on" : "off"]);
      expect(exit, flag).toBe(0);
    }
    const gateway = await startGatewayProcess(shop, {});
    const { api, webhooks } = gateway.first;
    expect([alone, api !== null, webhooks !== null]).toEqual([
      alone,
      alone === "gateway.api",
      alone === "gateway.webhooks",
    ]);
    // One door on each of the two names of this computer.
    expect(doorsOf(gateway.pid), alone).toHaveLength(2);
    await gateway.stop();
  }
});

it("the page for a phone opens on one address that is not a public one, and on no other", async () => {
  const address = privateAddress();
  if (address === null) return;
  const { cert, key } = testCertificate(address);
  const files = join(shop.at.home, "certs");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "c.pem"), cert);
  writeFileSync(join(files, "k.pem"), key);
  const words = ["--cert", join(files, "c.pem"), "--key", join(files, "k.pem"), "--home-port", "0"];
  const page = await startPage(shop, ["--home-lan", address, ...words]);
  expect(page.homeOrigin).toContain(address);
  const others = doorsOf(page.child.pid).filter((door) => !isHere(door));
  expect(others).toEqual([new URL(page.homeOrigin ?? "").host]);
});

it("every other address, and every name, is refused before anything is opened", () => {
  const refused = [
    ...["0.0.0.0", "0", "::", "[::]", "::0", "0x0.0.0.0", "00.0.0.0"],
    // Names say nothing about where they lead, today or tomorrow, so none is asked about.
    ...["localhost", "example.invalid", "home.example", "127.0.0.1.example"],
    ...[
      "8.8.8.8",
      "192.0.2.1",
      "169.254.1.1",
      "100.64.0.1",
      "172.32.0.1",
      "2001:db8::1",
      "fe80::1",
    ],
    ...["192.168.1.20/0", "192.168.1.20:80", "192.168.1.20,8.8.8.8", ""],
  ];
  for (const address of refused) {
    const words = [
      "web",
      "--home-lan",
      address,
      "--cert",
      "c.pem",
      "--key",
      "k.pem",
      "--port",
      "0",
    ];
    const { status, stdout, stderr } = spawnSync(process.execPath, [PROGRAM, ...words], {
      // Without the compiled code, which the first command of a new home writes at its end: on a busy disk that took more than a minute.
      env: { ...shop.env, NO_COLOR: "1", NODE_DISABLE_COMPILE_CACHE: "1" },
      ...{ cwd: shop.root, encoding: "utf8", timeout: 60_000 },
    });
    expect([address, status], stderr).toEqual([address, 2]);
    expect(`${stdout}${stderr}`).toMatch(/ERR_HOME_[A-Z_]+/u);
    expect(stdout).not.toContain("open at");
  }
});
