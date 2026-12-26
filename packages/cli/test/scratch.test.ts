/** The copies of files that a killed program leaves in the app home (plan §7.6). The program is a real one and a real SIGKILL ends it; the
 * replay server stands in for the model. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const another = async () => {
  await shop.scene([bash("true"), says(text("Ναι."))]);
  const said = await shop.cli(["run", "Κάτι άλλο", "-m", "accept-edits"]);
  expect(said.exit, said.err).toBe(0);
};

describe("the copies of the files of a run whose program was killed", () => {
  it("stay as long as somebody can go on with the run, and go when it has ended and another one begins", async () => {
    await shop.scene([
      bash("true", "c1"),
      calls(call("c2", "bash"), args({ command: "touch new" })),
      says(text("Ναι.")),
    ]);
    const run = await cutOff(shop, "Κάνε το", undefined, ["-m", "accept-edits"]);
    const scratch = join(shop.at.home, "scratch");
    const left = join(scratch, run);
    const [copies = ""] = readdirSync(left);
    const texts = readdirSync(join(left, copies)).map((one) =>
      readFileSync(join(left, copies, one), "utf8"),
    );
    expect(texts).toContain("ένα\n");

    await another();
    expect(existsSync(left)).toBe(true);
    const ended = await shop.cli(["cancel", run]);
    expect(ended.exit, ended.err).toBe(0);
    await another();
    expect(readdirSync(scratch)).toEqual([]);
  });
});
