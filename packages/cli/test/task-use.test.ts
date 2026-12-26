/**
 * `run --json` says what the whole task has taken (plan §11.1, §11.3): turns, failed tools and tokens of everybody who worked for it. The
 * receipt beside it is that of the last run alone. Everything here is the real program with the real kernel.
 * stands in: the replay servers, for real models, which would cost money. What they say that they gave is what the program has to say.
 */
import { KernelRunStore } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { newRunId } from "../src/work/begin.ts";
import { type TaskUse, useOfTask } from "../src/work/task-use.ts";
import { cutOff } from "./support/cut-off.ts";
import { ends } from "./support/taken.ts";
import { flat, partOf, runsIn, switchOff, switchOn } from "./support/team.ts";
import { down, many, twoModels } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
beforeEach(() => {
  for (const name of ["input_uncached_tokens", "input_cached_tokens", "output_tokens"] as const)
    told[name] = 0;
});
afterEach(closeReplays);
afterAll(() => shop.close());

const EDITS = ["-m", "accept-edits"];
/** What the answers of a test have told that they took. Every one of them is played once. */
const told = { input_uncached_tokens: 0, input_cached_tokens: 0, output_tokens: 0 };
/** An answer of which the provider says what it took. */
function costing(turn: object, input: number, output: number, cached = 0): object {
  told.input_uncached_tokens += input - cached;
  told.input_cached_tokens += cached;
  told.output_tokens += output;
  const counts = { prompt_tokens: input, completion_tokens: output, cached_tokens: cached };
  return { ...turn, usage: { dialect: "openai", ...counts } };
}
const reads = (path: string) => calls(call("c1", "read"), args({ path }));

async function use(...words: string[]): Promise<TaskUse> {
  const done = await shop.cli(["run", ...words, "--json"]);
  expect(done.exit, flat(done)).toBe(0);
  return (done.json() as { task: TaskUse }).task;
}

describe("what a whole task has taken", () => {
  it("is every answer of the model and every tool that failed", async () => {
    await shop.modelSays([
      costing(reads("δεν υπάρχει.txt"), 100, 10),
      costing(reads("a.txt"), 200, 20, 50),
      costing(says(text("Έτοιμο.")), 300, 30, 150),
    ]);
    const task = await use("Τι λέει το a.txt;");
    expect(task).toMatchObject({ runs: 1, turns: 3, tool_errors: 1, usage: told });
    expect(task.usage).toMatchObject({ input_uncached_tokens: 400, input_cached_tokens: 200 });
  });

  it("has whoever looked at the change after the end of the task", async () => {
    const { small, large } = await twoModels(
      shop,
      [costing(writes("β.txt", "δύο\n"), 100, 10), costing(says(text("Το έγραψα.")), 200, 20)],
      [costing(says(text(JSON.stringify({ verdict: "good", findings: [] }))), 700, 70)],
    );
    const task = await use("Γράψε το β.txt", ...EDITS, "--prefer", "thorough");
    expect(small.player.requests.length + large.player.requests.length).toBe(3);
    expect(task).toMatchObject({ runs: 2, turns: 3, tool_errors: 0, usage: told });
  });

  it("has the run that failed before another model took the task over", async () => {
    const { large } = await twoModels(
      shop,
      [costing(writes("γ.txt", "τρία\n"), 100, 10), ...many(down(), 12)],
      [costing(says(text("Το γ.txt υπάρχει.")), 500, 50)],
    );
    const words = ["Γράψε το γ.txt", ...EDITS, "--prefer", "economy"];
    const task = await use(...words);
    expect(large.player.requests).toHaveLength(1);
    expect(task).toMatchObject({ runs: 2, turns: 2, usage: told });
  });

  it("counts nobody twice when several agents work on it", async () => {
    await switchOn(shop, "parallel");
    await shop.scene([
      partOf("part-1", costing(writes("α/ένα.txt", "πρώτο\n"), 100, 10)),
      partOf("part-2", costing(writes("b/two.txt", "second\n"), 200, 20)),
      partOf("part-1", costing(says(text("Έτοιμο το πρώτο.")), 300, 30)),
      partOf("part-2", costing(says(text("The second is done.")), 400, 40)),
    ]);
    const parts = ["--part", "α: γράψε το ένα.txt", "--part", "b: write two.txt"];
    const task = await use("Φτιάξε δύο αρχεία", ...EDITS, ...parts);
    expect(task).toMatchObject({ runs: 3, turns: 4, tool_errors: 0, usage: told });
  });

  it("counts an agent once that took the part of another one over", async () => {
    await switchOn(shop, "parallel");
    await twoModels(
      shop,
      [
        partOf("part-1", costing(writes("α/ένα.txt", "πρώτο\n"), 100, 10)),
        partOf("part-1", costing(says(text("Έτοιμο το πρώτο.")), 200, 20)),
        ...many(partOf("part-2", down()), 8),
      ],
      [
        costing(writes("b/two.txt", "second\n"), 1_000, 100),
        costing(says(text("The second is done.")), 2_000, 200),
      ],
    );
    const parts = ["--part", "α: γράψε το ένα.txt", "--part", "b: write two.txt"];
    const task = await use("Φτιάξε δύο αρχεία", ...EDITS, ...parts);
    await switchOff(shop, "parallel");
    // Who leads, one agent for each part, and the one that took the second part over.
    expect(task).toMatchObject({ runs: 4, turns: 4, usage: told });
  });

  it("has a helper that worked before the run was cut off, also when its switch is off now", async () => {
    await shop.cli(["flags", "set", "tools.helper", "on"]);
    await shop.modelSays([
      costing(calls(call("h1", "helper"), args({ question: "Τι λέει το a.txt;" })), 100, 10),
      costing(says(text("Λέει ένα.")), 1_000, 100),
      costing(bash("touch γ.txt"), 200, 20),
    ]);
    const run_id = await cutOff(shop, "Ρώτα κάποιον", undefined, EDITS);
    await shop.cli(["flags", "set", "tools.helper", "off"]);
    await shop.modelSays([costing(says(text("Έτοιμο.")), 300, 30)]);
    const done = await shop.cli(["resume", run_id, "--json"]);
    expect(done.exit, flat(done)).toBe(0);
    // The command that nobody has answered did not end well, whoever goes on with the run.
    expect((done.json() as { task: TaskUse }).task).toMatchObject({
      ...{ runs: 2, turns: 4, tool_errors: 1, usage: told },
    });
  }, 60_000);

  it("does not know what an agent has used that ended with the task, and does not leave it out", async () => {
    const { system } = shop.at;
    const lead = await submit(system, newRunId());
    const { run_id } = lead.contract;
    const contract = { ...lead.contract, run_id: newRunId(), editable_scope: [] };
    const grant = await system.call("run.submit", { contract, parent_run_id: run_id });
    const agent = await KernelRunStore.connect({ appHome: shop.at.home, grant });
    await agent.append({ type: "status", payload: {}, nextState: "running" });
    await agent.append({ type: "tool_start", payload: { turn: 1, call: 0, tool: "read" } });
    await agent.close();
    const usage = { ...told, input_uncached_tokens: 100, output_tokens: 10, cost_usd: 0 };
    await ends(shop.at, lead.grant, "failed", "turn_limit", usage);
    const { receipt } = await system.call("run.receipt", { run_id: contract.run_id });
    expect(receipt?.state_reason).toBe("above_ended");
    // Its tool has no result, and that is no good end.
    expect(await useOfTask(system, run_id)).toMatchObject({
      ...{ runs: 2, turns: 0, tool_errors: 1 },
      ...{ usage: { input_uncached_tokens: null, output_tokens: null, cost_usd: null } },
    });
  });

  it("does not know what somebody has used who works on it after its end, until that one has a receipt", async () => {
    const { system } = shop.at;
    const lead = await submit(system, newRunId());
    const { run_id } = lead.contract;
    const usage = { ...told, input_uncached_tokens: 100, output_tokens: 10, cost_usd: 0 };
    await ends(shop.at, lead.grant, "failed", "turn_limit", usage);
    const contract = { ...lead.contract, run_id: newRunId(), editable_scope: [] };
    await system.call("run.submit", { contract, parent_run_id: run_id });
    expect(await useOfTask(system, run_id)).toMatchObject({
      ...{ runs: 2, usage: { input_uncached_tokens: null, output_tokens: null, cost_usd: null } },
    });
  });

  it("does not know the tokens when a provider does not say them, and never says zero", async () => {
    await shop.modelSays([
      { ...reads("a.txt"), usage: undefined },
      costing(says(text("Έτοιμο.")), 300, 30),
    ]);
    const task = await use("Τι λέει το a.txt;");
    expect(task.turns).toBe(2);
    expect(task.usage).toMatchObject({ input_uncached_tokens: null, output_tokens: null });
  });

  it("is what the command for the costs of a run has too, when one run did all of it", async () => {
    await shop.modelSays([
      costing(reads("a.txt"), 100, 10),
      costing(says(text("Λέει ένα.")), 300, 30, 200),
    ]);
    const task = await use("Τι λέει το a.txt;");
    const { shares, repeated } = (await shop.cli(["costs", "--run", "last", "--json"])).json() as {
      shares: Record<string, { requests: number; tokens: number | null }>;
      repeated: { tokens: number | null };
    };
    const parts = Object.values(shares);
    const { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens } = task.usage;
    expect(parts.reduce((all, { requests }) => all + requests, 0)).toBe(task.turns);
    expect(parts.reduce((all, { tokens }) => all + (tokens ?? 0), repeated.tokens ?? 0)).toBe(
      (fresh ?? 0) + (cached ?? 0) + (output_tokens ?? 0),
    );
    expect(task).toMatchObject({ runs: 1, usage: told });
  });

  it("begins with the task and not with the conversation", async () => {
    await shop.modelSays([costing(says(text("Ένα.")), 100, 10)]);
    await use("Πρώτο;");
    await shop.modelSays([says(text("Δύο."))]);
    const task = await use("Δεύτερο;", "--continue");
    expect(task).toMatchObject({ runs: 1, turns: 1 });
    expect(task.usage).not.toMatchObject(told);
    expect((await runsIn(shop)).length).toBeGreaterThan(1);
  });
});
