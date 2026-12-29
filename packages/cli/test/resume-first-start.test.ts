/**
 * `resume` goes on with what the first start said (plan H1): the options of `run` that change the run and that `resume` cannot ask for
 * again. Each one is written into the record of the run, and `resume` keeps it or says why it cannot. The program, the kernel and the
 * record are the real ones; the model is played.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { setupOfRun } from "../src/work/story.ts";
import { cutOff } from "./support/cut-off.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

describe("resume, after a first start with options", () => {
  it("cannot go on with the stored parts when the first start read a trial folder", async () => {
    await shop.scene([bash("touch x"), says(text("Έτοιμο."))]);
    const run_id = await cutOff(shop, "Τι κάνει το έργο;", async () => undefined, [
      "--parts",
      shop.inProject("."),
    ]);
    const done = await shop.cli(["resume", run_id]);
    expect(done.exit).not.toBe(0);
    expect(done.err).toContain("begun with --parts");
  });

  it("finds in the record that the first start had --no-snapshots", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    const said = await shop.cli(["run", "Τι κάνει το έργο;", "--no-snapshots", "--json"]);
    expect(said.exit, said.err).toBe(0);
    const { run_id } = said.json() as { run_id: string };
    const setup = await setupOfRun(shop.at.system, run_id);
    expect(setup?.no_snapshots).toBe(true);
  });
});
