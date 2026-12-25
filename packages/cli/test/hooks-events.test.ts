/**
 * Every hook that the owner has approved runs at its moment, in the program itself (plan §12, H5, H6): the two around a compaction, and
 * all ten of the plan in real runs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { HookEvent } from "@harness/hooks";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { hookAt } from "./support/guards.ts";
import { flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["flags", "set", "context.compaction", "on"])).exit).toBe(0);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const BESIDE = "context.background_compaction";
const FINE = `() => ({ action: "allow", reason: "εντάξει" })`;
const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));

/** A run that reads files until the window of its model is filled up to the point of the policy, and then answers. */
async function longRun(files = 2, end: unknown = says(text("Τα διάβασα."))) {
  const names = Array.from({ length: files }, (_, at) => `μεγάλο${at + 1}.txt`);
  const server = await shop.scene([...names.map((name, at) => read(name, `c${at}`)), end]);
  for (const name of names) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(name), `${lines.join("\n")}\n`);
  }
  const model = { id: "replay-model", context_window: 17_000, max_output_tokens: 1_024 };
  shop.models({
    default: "replay/replay-model",
    providers: [{ id: "replay", dialect: "openai", base_url: `${server.url}/v1`, models: [model] }],
  });
  const done = await shop.cli(["run", "Διάβασε τα αρχεία"]);
  const { requests } = server.player;
  return { done, last: JSON.stringify(requests.at(-1)), hooks: await heardIn("last") };
}

/** Which hooks a run has heard, and what they said, from the record of the run in the kernel. */
async function heardIn(run: string): Promise<string[]> {
  const { system } = shop.at;
  const run_id = run === "last" ? ((await runsIn(shop)).at(-1)?.run_id ?? "") : run;
  const spans = await system.call("ledger.query_trace", { trace_id: run_id });
  return spans.flatMap(({ attributes }) => {
    const { hook_id, event, verdict } = attributes as Record<string, string>;
    return event === undefined ? [] : [`${hook_id} at ${event}: ${verdict}`];
  });
}

describe("the hooks around a compaction", () => {
  const withdraw = async (...ids: string[]) => {
    for (const id of ids) expect((await shop.cli(["hooks", "withdraw", id])).exit).toBe(0);
  };

  it("are asked before it and told after it, once each", async () => {
    await hookAt(shop, { id: "before-it", event: "PreCompact" }, FINE);
    await hookAt(shop, { id: "after-it", event: "PostCompact", security: false }, FINE);
    const { done, last, hooks } = await longRun();
    expect(done.exit, flat(done)).toBe(0);
    expect(flat(done)).toContain("the conversation was shortened");
    expect(last).toContain("session_state");
    expect(hooks).toEqual(["before-it at PreCompact: allow", "after-it at PostCompact: allow"]);
    await withdraw("before-it", "after-it");
  });

  it.each([
    ["when it is time", "off", 2],
    ["beside the conversation", "on", 3],
  ])(
    "can refuse it %s: the conversation stays whole and the run goes on",
    async (_, beside, files) => {
      expect((await shop.cli(["flags", "set", BESIDE, beside])).exit).toBe(0);
      const no = `() => ({ action: "deny", reason: "όχι τώρα, κράτα τα όλα" })`;
      await hookAt(shop, { id: "keep-all", event: "PreCompact" }, no);
      await hookAt(shop, { id: "after-it", event: "PostCompact", security: false }, FINE);
      const { done, last, hooks } = await longRun(files);
      expect(done.exit, flat(done)).toBe(0);
      expect(flat(done)).toContain("όχι τώρα, κράτα τα όλα");
      expect(flat(done)).not.toContain("was shortened");
      expect(last).toContain("γραμμή 77 του αρχείου μεγάλο1.txt");
      expect(new Set(hooks)).toEqual(new Set(["keep-all at PreCompact: deny"]));
      await withdraw("keep-all", "after-it");
      expect((await shop.cli(["flags", "set", BESIDE, "off"])).exit).toBe(0);
    },
  );

  it("can refuse it until the window is full: the run ends, and says that the window was full", async () => {
    const no = `() => ({ action: "deny", reason: "κράτα τα όλα" })`;
    await hookAt(shop, { id: "keep-all", event: "PreCompact" }, no);
    const message = "This model's maximum context length is 17000 tokens.";
    const full = { chunks: [], finish: { error: { status: 400, message } } };
    const { done, hooks } = await longRun(5, full);
    expect(done.exit, flat(done)).toBe(6);
    expect(flat(done)).toContain("it is larger than the window of the model (17000 tokens)");
    // Once for each request, and none after the refusal of the model.
    expect(hooks).toEqual(Array(4).fill("keep-all at PreCompact: deny"));
    await withdraw("keep-all");
  });

  it("that break refuse it when they guard, and change nothing when they only watch", async () => {
    const broken = `() => { throw new Error("χάλασε"); }`;
    await hookAt(shop, { id: "guards", event: "PreCompact" }, broken);
    const guarded = await longRun();
    expect(guarded.done.exit, flat(guarded.done)).toBe(0);
    expect(flat(guarded.done)).not.toContain("was shortened");
    await withdraw("guards");
    await hookAt(shop, { id: "watches", event: "PreCompact", security: false }, broken);
    const watched = await longRun();
    expect(watched.done.exit, flat(watched.done)).toBe(0);
    expect(flat(watched.done)).toContain("was shortened");
    await withdraw("watches");
  });
});

it("each of the ten events of the plan reaches its hook in a real run", async () => {
  const contract = new URL("../../../schemas/hook.schema.json", import.meta.url);
  const events: readonly HookEvent[] = JSON.parse(readFileSync(contract, "utf8")).$defs.HookEvent
    .enum;
  expect(events).toHaveLength(10);
  for (const event of events)
    await hookAt(shop, { id: `at-${event.toLowerCase()}`, event, security: false }, FINE);
  // A long run with tools, a task with two agents, and a run that fails.
  await longRun();
  await switchOn(shop, "parallel");
  await shop.scene([
    partOf("part-1", writes("one/x.txt", "1\n")),
    partOf("part-2", writes("two/x.txt", "2\n")),
    partOf("part-1", says(text("Ένα."))),
    partOf("part-2", says(text("Δύο."))),
  ]);
  const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
  const team = await shop.cli(["run", "Δύο φάκελοι", "--mode", "accept-edits", ...parts]);
  expect(team.exit, flat(team)).toBe(0);
  await shop.scene([says(text("Δεν μπορώ."))]);
  const failed = await shop.cli(["run", "Κάνε το", "--check", "false"]);
  expect(failed.exit, flat(failed)).not.toBe(0);
  const heard = new Set<string>();
  for (const { run_id } of await runsIn(shop))
    for (const line of await heardIn(run_id)) heard.add(line.split(" at ")[1]?.split(":")[0] ?? "");
  expect([...heard].sort()).toEqual([...events].sort());
});
