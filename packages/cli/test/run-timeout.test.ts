/** `run --timeout MINUTES`: a run that reaches its time ends cleanly with its receipt. Its time was its budget, so the exit code is 5 (plan H12). */

import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Around } from "./support/terminal.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const run = (words: string[], around: Around = {}) => shop.cli(["run", ...words], around);

describe("run --timeout", () => {
  it.each([
    [["--timeout", "0"], "--timeout has to be more than 0"],
    [["--timeout", "x"], '--timeout takes a whole number, not "x"'],
    [
      ["--timeout", "5", "--max-minutes", "5"],
      "--timeout goes neither with --max-minutes: name one time limit",
    ],
  ])("refuses %j before anything begins", async (more, message) => {
    await shop.scene([says(text("nobody asks"))]);
    const done = await run(["Τι κάνει;", ...more]);
    expect(done.exit).toBe(2);
    expect(done.err).toContain(message);
  });

  it("does not change a run that ends in time", async () => {
    await shop.scene([says(text("Ναι."))]);
    const done = await run(["Τι κάνει;", "--timeout", "5", "--json"]);
    expect(done.exit).toBe(0);
    expect(done.json()).toMatchObject({ terminal_state: "succeeded" });
  });

  it("ends a run that reaches its time with its receipt and the exit code of a used up budget", async () => {
    await shop.scene([bash("sleep 90; touch late.txt"), says(text("Ποτέ."))]);
    // A person says yes to the command, so that it really runs, and the time of the run is over while it does.
    const yes = [["Allow this once?", "y"] as const];
    const done = await run(["Γράψε το late.txt", "-m", "accept-edits", "--timeout", "1"], {
      isTerminal: true,
      replies: yes,
    });
    expect(done.exit).toBe(5);
    expect(done.err).toContain("the time of --timeout is over");
    expect(done.out).toContain("budget exhausted: time limit");
    expect(existsSync(shop.inProject("late.txt"))).toBe(false);
  }, 180_000);
});
