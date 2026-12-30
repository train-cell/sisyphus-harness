/** The whole program finds its compiled code where another one has kept it: the interface, a task in it and the client of the model (plan §7.8). */
import { readdirSync, statSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { codePlace } from "../../src/code-cache.ts";
import { Workshop } from "../support/workshop.ts";
import { Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** One task in the interface, up to its end. The tests of the interface keep no code, and this one does. */
async function oneTask(): Promise<void> {
  await shop.scene([says(text("Έτοιμο."))]);
  const terminal = new Terminal(shop, { env: { NODE_DISABLE_COMPILE_CACHE: undefined } });
  try {
    await terminal.sees("no run yet");
    terminal.type("Τι κάνει;", KEY.enter);
    await terminal.sees("succeeded");
    terminal.type("/quit", KEY.enter);
    expect((await terminal.ended).code).toBe(0);
  } finally {
    await terminal.close();
  }
}

it("is there for the interface and for a task with a model, so their end has next to nothing to write", async () => {
  const { mark, folder } = codePlace({ APP_HOME: shop.at.home }) ?? expect.unreachable("a home");
  const files = () =>
    readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile());
  await oneTask();
  await expect.poll(() => statSync(mark).size, { timeout: 60_000 }).toBeGreaterThan(0);
  const kept = files().length;
  expect(kept).toBeGreaterThan(1_000);
  await oneTask();
  expect(files().length - kept).toBeLessThan(20);
});
