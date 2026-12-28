/**
 * The pairing that the owner begins on the page (plan Appendix C, H14 P4): the real pairing program in its own process, with the stand-in library
 * of the tests and a server on this computer. No phone is paired with WhatsApp, and nothing reaches it.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { PagePairing, pairedSessionAt } from "../../src/whatsapp/index.ts";
import { installStandIn } from "../support/standin-library.ts";
import { StandInServer } from "../support/whatsapp-server.ts";

let home: string;
let folder: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-page-pairing-"));
  folder = join(home, "gateways", "whatsapp", "session");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** stands in: the WhatsApp library with its server, which only the owner may connect. */
async function pairingWith(env: Record<string, string> = {}) {
  const server = await StandInServer.start();
  onTestFinished(() => server.close());
  server.goOnline();
  installStandIn(home, server.url);
  const pairing = new PagePairing({ appHome: home, env: { PATH: process.env.PATH, ...env } });
  onTestFinished(async () => {
    await pairing.stop();
  });
  return { server, pairing };
}
const SLOWLY = { timeout: 30_000 };

it("gives each code that the phone reads, the newest one alone, and none after the phone has taken it", async () => {
  const { server, pairing } = await pairingWith();
  expect(pairing.shown).toBeNull();
  const begun = Date.now();
  const first = pairing.begin();
  expect(first).toMatchObject({ state: "waiting", code: null });
  expect(Math.abs(Date.parse(first.until_utc) - begun - 180_000)).toBeLessThan(5_000);
  await expect.poll(() => server.connections, SLOWLY).toBe(1);
  server.showQr("2@first,code");
  await expect.poll(() => pairing.shown?.code, SLOWLY).toBe("2@first,code");
  server.showQr("2@second,code");
  await expect.poll(() => pairing.shown?.code, SLOWLY).toBe("2@second,code");
  // A second wish is the same pairing, with the code and the time that it has.
  expect(pairing.begin()).toEqual({ ...first, code: "2@second,code" });
  expect(server.connections).toBe(1);
  server.acceptPairing();
  await expect.poll(() => pairing.shown?.state, SLOWLY).toBe("paired");
  expect(pairing.shown?.code).toBeNull();
  expect(pairedSessionAt(folder)).toBe(true);
}, 60_000);

it("a stop leaves no session and no program, and the next pairing goes through", async () => {
  const { server, pairing } = await pairingWith();
  pairing.begin();
  await expect.poll(() => server.connections, SLOWLY).toBe(1);
  server.showQr("2@taken,back");
  await expect.poll(() => pairing.shown?.code, SLOWLY).toBe("2@taken,back");
  expect(await pairing.stop()).toMatchObject({ state: "stopped", code: null });
  expect(existsSync(join(folder, "creds.json"))).toBe(false);
  // A stop of what has ended already changes nothing.
  expect(await pairing.stop()).toMatchObject({ state: "stopped" });
  pairing.begin();
  await expect.poll(() => server.connections, SLOWLY).toBe(2);
  server.acceptPairing();
  await expect.poll(() => pairing.shown?.state, SLOWLY).toBe("paired");
}, 60_000);

it("a library that is not there is a pairing that has failed", async () => {
  const pairing = new PagePairing({ appHome: home, env: { PATH: process.env.PATH } });
  expect(pairing.begin().state).toBe("waiting");
  await expect.poll(() => pairing.shown?.state, SLOWLY).toBe("failed");
  expect(await pairing.stop()).toMatchObject({ state: "failed", code: null });
}, 60_000);
