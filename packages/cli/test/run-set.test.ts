/** `run --set KEY=VALUE` (plan H12): one setting for one run, out of a list of harmless ones. */
import { EFFORTS } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { setIn } from "../src/work/set-once.ts";
import { storyOf } from "../src/work/story.ts";
import { killedAtWork } from "./support/cut-off.ts";
import { partOf, switchOn } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const inOne = (all: string) => all.replace(/\s+/g, " ");
const systemOf = (request: unknown): string => {
  const { messages } = request as { messages: { role: string }[] };
  return JSON.stringify(messages.filter(({ role }) => role === "system"));
};
const read = (id: string, path = "a.txt") => [call(id, "read"), args({ path })];
/** The longest line about a call. */
const longest = ({ out, err }: { readonly out: string; readonly err: string }) =>
  Math.max(
    ...`${out}\n${err}`
      .split("\n")
      .filter((line) => line.startsWith("· read"))
      .map((line) => line.length),
  );
/** The order in which the calls of the last run began and ended. */
async function steps(): Promise<string[]> {
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  const { events } = await shop.at.system.call("run.events", {
    ...{ run_id: run?.run_id ?? "", after_seq: 0, limit: 500 },
  });
  return events
    .filter(({ event_type: type }) => ["tool_start", "tool_result"].includes(type))
    .map(({ event_type: type }) => type.slice(5));
}

describe("run --set", () => {
  it("sets the manner, the reads at once and the width for this run, and nothing for the next one", async () => {
    const reads = () =>
      calls(...read("r1"), ...read("r2"), ...read("r3", `${"μακρύ-".repeat(15)}.txt`));
    const turns = [reads(), says(text("Ένα.")), reads(), says(text("Δύο."))];
    const server = await shop.scene(turns);
    const set = ["manner=economy", "parallelism=1", "width=44"].flatMap((one) => ["--set", one]);
    const said = await shop.cli(["run", "Διάβασε το a.txt", ...set], { columns: 200 });
    expect(said.exit, said.err).toBe(0);
    expect(await steps()).toEqual(["start", "result", "start", "result", "start", "result"]);
    const words = JSON.stringify(EFFORTS.economy.words).slice(1, -1);
    expect(words.length).toBeGreaterThan(20);
    expect(systemOf(server.player.requests[0]?.request)).toContain(words);

    const next = await shop.cli(["run", "Ξανά", "--continue"], { columns: 200 });
    expect(next.exit, next.err).toBe(0);
    expect(longest(said)).toBeLessThanOrEqual(44);
    expect(longest(next)).toBeGreaterThan(80);
    expect(systemOf(server.player.requests[2]?.request)).not.toContain(words);
    expect((await steps()).slice(0, 3)).toEqual(["start", "start", "start"]);
  });

  it("prefers as --prefer does, and refuses both together", async () => {
    await shop.scene([says(text("Ναι."))]);
    const said = await shop.cli(["run", "Τι;", "--set", "prefer=economy", "--json"]);
    expect(said.exit, said.err).toBe(0);
    const { run_id } = said.json() as { run_id: string };
    const { items } = await shop.at.system.call("route.list", { run_id });
    expect(items[0]?.decision.preference).toBe("economy");
    const both = await shop.cli(["run", "Τι;", "--set", "prefer=economy", "--prefer", "thorough"]);
    expect([both.exit, inOne(both.err).includes("say the same thing")]).toEqual([2, true]);
  });

  it("stays with a run that another program goes on with", async () => {
    await shop.scene([says(text("Κανείς δεν ρώτησε."))]);
    const id = await killedAtWork(shop, "Διάβασε", undefined, ["--set", "parallelism=1"]);
    await shop.modelSays([calls(...read("r1"), ...read("r2")), says(text("Έγινε."))]);
    expect((await shop.cli(["resume", id])).exit).toBe(0);
    expect(await steps()).toEqual(["start", "result", "start", "result"]);
  });

  it("holds for every agent of a task that several do, and for whoever goes on with it", async () => {
    await shop.scene([says(text("Ναι."))]);
    await switchOn(shop, "parallel");
    const words = JSON.stringify(EFFORTS.economy.words).slice(1, -1);
    const parts = ["--part", "α: γράψε το ένα.txt", "--part", "b: write two.txt"];
    const team = [...parts, "--mode", "accept-edits", "--set", "manner=economy"];
    // Whoever goes on with it before the way is written down finds a task of one agent.
    const isShared = async (run: string) => {
      while ((await storyOf(shop.at.system, run)).agents.length === 0)
        await new Promise((next) => setTimeout(next, 50));
    };
    const id = await killedAtWork(shop, "Φτιάξε δύο αρχεία", isShared, team);
    const setup = (await storyOf(shop.at.system, id)).setup;
    expect(setup?.set_once).toEqual({ manner: "economy" });
    const server = await shop.modelSays([
      partOf("part-1", says(text("Ένα."))),
      partOf("part-2", says(text("Δύο."))),
      partOf("part-1", says(text("Ένα."))),
      partOf("part-2", says(text("Δύο."))),
    ]);
    const on = await shop.cli(["resume", id]);
    expect(on.exit, on.screen).toBe(0);
    const fronts = server.player.requests.map(({ request }) => systemOf(request).includes(words));
    expect(fronts.length).toBeGreaterThanOrEqual(2);
    expect(fronts).not.toContain(false);
  });

  it.each([
    ["mode=accept_edits", "what the run may do"],
    ["trust.auto_review=on", "what the run may do"],
    ["network=open", "what the run may do"],
    ["max_tokens=9000000", "it is a limit"],
    ["budget=large", "it is a limit"],
    ["model=other/one", "where the words of the task go"],
    ["base_url=https://example.com", "where the words of the task go"],
    ["proxy=http://example.com", "where the words of the task go"],
    ["colour=red", "does not know"],
    ["parallelism=9", "1 to 8, not"],
    ["parallelism=0", "1 to 8, not"],
    ["width=1e2", "20 to 400, not"],
    ["manner=cheap", "economy, balanced, thorough"],
    ["manner", "needs a value"],
    ["constructor=1", "does not know"],
  ])("refuses %s with the reason", (word, why) => {
    expect(() => setIn([word])).toThrow(why);
  });

  it("refuses the same setting twice, and before anything begins", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    expect(() => setIn(["width=80", "width=90"])).toThrow("width twice");
    const said = await shop.cli(["run", "Τι;", "--set", "mode=worktree"]);
    expect([said.exit, server.player.requests.length]).toEqual([2, 0]);
  });
});
