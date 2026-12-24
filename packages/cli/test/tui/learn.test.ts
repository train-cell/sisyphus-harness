/**
 * `/learn` in the interface: the same command as on the command line, in the real program in a pseudo terminal (plan §14, D47).
 * Its answer is the answer of `learn`, and a flag that it sets is set for the next command as well.
 */
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { type Given, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let shop: Workshop;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
});
afterAll(() => shop.close());

function start(given: Given = {}): Terminal {
  const terminal = new Terminal(shop, given);
  open.push(terminal);
  return terminal;
}

describe("/learn in the interface", () => {
  it("says that learning is off, turns it on, and says so again, as the command does", async () => {
    // A project of its own, so that the terminal does not start in the checkout that runs the test.
    await shop.scene([says(text("Έτοιμο."))]);
    const at = start();
    await at.sees("no run yet");
    at.type("/learn", KEY.enter);
    await at.sees("learning is off");
    expect(at.text).toContain(`${BRAND.command} learn on`);
    at.type("/learn on", KEY.enter);
    await at.sees("learning is on");
    at.type("/learn", KEY.enter);
    await at.sees("learning is on");
    at.save("learn-on");
    // The state that the interface set is the state that the command line sees.
    expect((await shop.cli(["learn"])).out).toContain("learning is on");
    at.type("/learn off", KEY.enter);
    await at.sees("learning is off");
    let said = "";
    for (let tries = 0; tries < 50 && !said.includes("learning is off"); tries++) {
      said = (await shop.cli(["learn"])).out;
    }
    expect(said).toContain("learning is off");
    expect(said).not.toContain("learning is on");
  });
});
