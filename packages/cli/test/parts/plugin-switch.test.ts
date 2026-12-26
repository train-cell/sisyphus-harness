/**
 * `plugin off ID` and `plugin on ID` (plan §12, point 6): the owner's connection puts a plugin away and brings it back. While it is off,
 * no run is given its tools, and when it is on again the next run is given them.
 */
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, TOOL_PACK } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/echo-pack", import.meta.url));
const PACK = "echo-pack";
const TOOL = "organ__echo-pack__echo";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  const changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.deferral", "tools.grown"]) {
    const on = await shop.cli(["flags", "set", flag, "on"]);
    expect(on.exit, on.out + on.err).toBe(0);
  }
  await changes.tried("echo-pack-1", PACK, folderTexts(FIXTURE), TOOL_PACK);
}, 600_000);
afterEach(closeReplays);
afterAll(() => shop.close());

/** The names the model is told of in its first request: the tool is named when it is on the shelf (as a deferred tool, or in the list). */
async function namesIn(turns: unknown[]) {
  const server = await shop.modelSays(turns);
  const done = await shop.cli(["run", "Σκέψου", "-m", "ask", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  const [first] = server.player.requests.map(({ request }) => request);
  return {
    listed: (first?.tools ?? []).some(({ name }) => name === TOOL),
    named: (first?.messages ?? []).some(({ text }) => text.includes(TOOL)),
  };
}

describe("plugin off and plugin on: a plugin that is off is given to no run", () => {
  it("is given to a run while it is on, to none while it is off, and to the next run once it is on again", async () => {
    expect(await namesIn([says(text("Εντάξει."))])).toEqual({ listed: false, named: true });

    const off = await shop.cli(["plugin", "off", PACK]);
    expect(off.exit, off.out + off.err).toBe(0);
    expect(off.out).toMatch(/turned off|κλειστό/);
    expect(await namesIn([says(text("Εντάξει."))])).toEqual({ listed: false, named: false });

    const on = await shop.cli(["plugin", "on", PACK]);
    expect(on.exit, on.out + on.err).toBe(0);
    expect(on.out).toMatch(/turned on again|ανοιχτό ξανά/);
    expect(await namesIn([says(text("Εντάξει."))])).toEqual({ listed: false, named: true });
  });

  it("refuses to turn off a plugin that the store does not have", async () => {
    const done = await shop.cli(["plugin", "off", "no-such-plugin"]);
    expect(done.exit, done.out + done.err).not.toBe(0);
  });
});
