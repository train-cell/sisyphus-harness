/**
 * A server that the person has switched off is off for the whole task (plan M8.2, D96): for its agents, for whoever goes on with it after a
 * loss, and for a message that waited. The program, the kernel and the record are the real ones, the server is a program of the tests, and the
 * model is played.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { setupOfRun } from "../src/work/story.ts";
import { cutOff } from "./support/cut-off.ts";
import { demoServerIn } from "./support/mcp-stand-in.ts";
import { flat, partOf, switchOn } from "./support/team.ts";
import { needsYes, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "parallel");
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** The person says yes to whatever is asked at the terminal, however often. */
const yes = {
  isTerminal: true,
  replies: Array.from({ length: 6 }, () => ["Allow this once?", "y"] as const),
};
const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];

describe("a server that the person has switched off", () => {
  const twoParts = () => [
    partOf("part-1", writes("one/x.txt", "1\n")),
    partOf("part-2", writes("two/x.txt", "2\n")),
    partOf("part-1", says(text("Ένα."))),
    partOf("part-2", says(text("Δύο."))),
  ];
  const inParts = async (...more: string[]) => {
    await shop.scene(twoParts());
    const demo = demoServerIn(shop.root, shop.at.home);
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "a server");
    const words = ["run", "Δύο φάκελοι", "--mode", "accept-edits", ...parts, ...more];
    const ran = await shop.cli(words, yes);
    expect(ran.exit, flat(ran)).toBe(0);
    const { runs } = await shop.at.system.call("run.list", { limit: 500 });
    const lead = runs.find(({ parent_run_id }) => parent_run_id === null)?.run_id ?? "";
    // Whoever goes on with the task reads there what is off.
    expect((await setupOfRun(shop.at.system, lead))?.without_servers).toEqual(
      more.length === 0 ? undefined : ["demo"],
    );
    return demo.methods().filter((method) => method === "started");
  };

  it("starts for each agent of a task in parts, as long as nobody has switched it off", async () => {
    expect(await inParts()).toHaveLength(2);
  });

  it("starts for no agent of the task either", async () => {
    expect(await inParts("--without-server", "demo")).toEqual([]);
  });

  it("stays off when somebody goes on with the run after its program was lost", async () => {
    await shop.scene([needsYes(), says(text("Έτοιμο."))]);
    const demo = demoServerIn(shop.root, shop.at.home);
    const off = ["--without-server", "demo"];
    const run_id = await cutOff(shop, "Τι ώρα είναι;", async () => undefined, off);
    expect((await setupOfRun(shop.at.system, run_id))?.without_servers).toEqual(["demo"]);
    const done = await shop.cli(["resume", run_id], yes);
    expect(done.exit, flat(done)).toBe(0);
    expect(flat(done)).toContain("the server demo is off for this run, as you have said");
    expect(demo.methods()).toEqual([]);
  });
});
