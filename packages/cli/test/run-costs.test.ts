/**
 * What the requests of one task were for (plan §15 "What each receipt shows"), with the real program, a real kernel and its own record. Every
 * request counts once, so the rows together are what the receipt of the task has. stands in: the replay servers, for models that cost money.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { RunCosts } from "@harness/bff";
import type { ContractTypes } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { useOfTask } from "../src/work/task-use.ts";
import { hookAt } from "./support/guards.ts";
import { writesLargeTrace } from "./support/large-trace.ts";
import { switchOn } from "./support/team.ts";
import { twoModels } from "./support/two-models.ts";
import { signedIn, startPage, stopPages } from "./support/web-page.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { lastSpans } from "./trace/spans.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(closeReplays);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

const used = (turn: object, prompt_tokens: number, cached_tokens: number | null, out: number) => ({
  ...turn,
  usage: {
    ...{ dialect: "openai", prompt_tokens, completion_tokens: out },
    ...(cached_tokens === null ? {} : { cached_tokens }),
  },
});
const busy = { chunks: [], finish: { error: { status: 503, retry_after_ms: 1 } } };
const costs = async (run: string) =>
  (await shop.cli(["costs", "--run", run, "--json"])).json() as RunCosts;
const receiptOf = async (run_id: string) =>
  (await shop.at.system.call("run.receipt", { run_id })).receipt?.usage as ContractTypes["Usage"];
const sum = ({ shares, repeated }: RunCosts) =>
  Object.values(shares).reduce((all, one) => all + (one.tokens ?? 0), repeated.tokens ?? 0);
const taken = (usage: ContractTypes["Usage"]) =>
  (usage.input_uncached_tokens ?? 0) +
  (usage.input_cached_tokens ?? 0) +
  (usage.output_tokens ?? 0);

describe("the costs of one run", () => {
  it("keep work apart from what was repeated, and from the requests after a failure or a failed check", async () => {
    await shop.modelSays([
      busy,
      used(says(text("Έτοιμο.")), 1_000, 0, 10),
      used(writes("ok.txt", "ναι\n"), 1_100, 900, 20),
      used(says(text("Τώρα ναι.")), 1_200, 1_100, 30),
    ]);
    const words = ["-m", "accept-edits", "--check", "test -f ok.txt"];
    // Without this a check that fails ends the run, and nothing is done again.
    expect((await shop.cli(["flags", "set", "runtime.check_repair", "1"])).exit).toBe(0);
    const ran = await shop.cli(["run", "Φτιάξε το", ...words]);
    expect(ran.exit, `${ran.err}\n${ran.out}`).toBe(0);

    const told = await costs("last");
    expect(told).toMatchObject({ runs: 1, is_open: false, is_cut: false });
    expect(told.shares.work).toMatchObject({ requests: 1, tokens: 1_010, unmeasured: 0 });
    // One request that failed, and two after the check had said no.
    expect(told.shares.retries).toMatchObject({ requests: 3, tokens: 350, unmeasured: 0 });
    expect(told.repeated).toEqual({ tokens: 2_000, unmeasured: 0 });
    expect(told.commands).toEqual({ count: 2, ms: expect.any(Number) });
    for (const duty of ["planning", "checks", "learning"] as const)
      expect(told.shares[duty].requests).toBe(0);
    for (const { ms } of [told.shares.work, told.shares.retries])
      expect(ms).toBeGreaterThanOrEqual(0);
    expect(told.first_word_ms).toBeGreaterThanOrEqual(0);
    expect(told.decisions).toEqual([
      expect.objectContaining({ duty: "work", model: "replay/replay-model", step: 0 }),
    ]);

    expect(sum(told)).toBe(taken(await receiptOf(told.run_id)));
    // What `run --json` says of the whole task is the same: three answers, with the one before the failed check, and not the refusal.
    const task = await useOfTask(shop.at.system, told.run_id);
    expect(task).toMatchObject({ runs: 1, turns: 3, tool_errors: 0 });
    expect(taken(task.usage)).toBe(sum(told));
  });

  it("say what nobody has measured, and never show it as zero", async () => {
    await shop.modelSays([says(text("Δεν λέω πόσα."))]);
    await shop.cli(["run", "Πόσα;"]);
    const told = await costs("last");
    expect(told.shares.work).toMatchObject({ requests: 1, tokens: null, unmeasured: 1 });
    expect(told.repeated).toEqual({ tokens: null, unmeasured: 1 });
    const { out } = await shop.cli(["costs", "--run", "last"]);
    expect(out).toMatch(/useful work +1 +not measured/);
    expect(out).not.toContain("0.0 s");
    expect(out).toMatch(/repeated context +not measured/);
    expect(out).toMatch(/planning +none/);
    expect(out).toContain("replay/replay-model");
  });

  it("have what was read, when the server does not say how much of it was read again", async () => {
    await shop.modelSays([used(says(text("Ναι.")), 700, null, 7)]);
    await shop.cli(["run", "Ναι;"]);
    const told = await costs("last");
    expect(told.shares.work.tokens).toBe(707);
    expect(told.repeated).toEqual({ tokens: null, unmeasured: 1 });
  });

  it("are given for a run whose spans are more than one answer of the kernel holds", async () => {
    await shop.modelSays([says(text("Πολλά."))]);
    await shop.cli(["run", "Πολλά βήματα"]);
    const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    await writesLargeTrace(shop.at.system, run?.run_id ?? "");
    const { out, err, exit } = await shop.cli(["costs", "--run", "last"]);
    expect(exit, err).toBe(0);
    expect(out).toMatch(/useful work +1 +not measured/);
  });

  it("are all planning for a run that only plans", async () => {
    await shop.modelSays([used(says(text("Το σχέδιο.")), 500, 0, 5)]);
    await shop.cli(["run", "Σχεδίασε", "-m", "plan"]);
    const { shares } = await costs("last");
    expect([shares.planning.tokens, shares.work.requests]).toEqual([505, 0]);
  });

  it("count no request for a task that a hook refused before the first one", async () => {
    const refuses = { id: "refuses", event: "UserPromptSubmit", security: false } as const;
    await hookAt(shop, refuses, `() => ({ action: "deny", reason: "όχι" })`);
    const server = await shop.modelSays([says(text("Δεν το λέω."))]);
    expect((await shop.cli(["run", "Κάτι που δεν επιτρέπεται"])).exit).not.toBe(0);
    await rm(join(shop.at.home, "hooks", refuses.id), { recursive: true });
    expect(server.player.requests).toHaveLength(0);
    // Its turn is in the trace, as the place of what the hooks did, and it is no request.
    const silent = (await lastSpans(shop)).filter(({ name }) => name === "harness.turn");
    expect(silent.map(({ attributes }) => attributes.asked_model)).toEqual([false]);
    const told = await costs("last");
    expect(told).toMatchObject({ runs: 1, is_open: false, first_word_ms: null });
    for (const share of Object.values(told.shares))
      expect(share).toMatchObject({ requests: 0, unmeasured: 0 });
    expect(told.repeated.unmeasured).toBe(0);
    const { out } = await shop.cli(["costs", "--run", "last"]);
    expect(out).toMatch(/useful work +none/);
  });

  it("refuse a run that is not there", async () => {
    expect((await shop.cli(["costs", "--run", "nobody"])).exit).toBe(2);
  });
});

it("the costs of a task have the plan, the work and the review of all of its agents, and the page has the same", async () => {
  await switchOn(shop, "planned");
  const good = 'Το διάβασα.\n{"verdict": "good", "findings": []}';
  await twoModels(
    shop,
    [used(writes("α.txt", "σωστό\n"), 1_000, 0, 10), used(says(text("Έγραψα.")), 2_000, 1_000, 20)],
    [used(says(text("Γράψε το.")), 300, 0, 3), used(says(text(good)), 400, 0, 4)],
  );
  const words = ["--mode", "accept-edits", "--plan-first", "--check", "grep -q σωστό α.txt"];
  const ran = await shop.cli(["run", "Γράψε σωστό στο α.txt", ...words]);
  expect(ran.exit, ran.screen).toBe(0);

  const told = await costs("last");
  expect(told.runs).toBe(4);
  expect(told.shares.planning).toMatchObject({ requests: 1, tokens: 303 });
  expect(told.shares.work).toMatchObject({ requests: 2, tokens: 2_030 });
  expect(told.shares.checks).toMatchObject({ requests: 1, tokens: 404 });
  expect(told.repeated.tokens).toBe(1_000);
  expect(sum(told)).toBe(taken(await receiptOf(told.run_id)));
  const task = await useOfTask(shop.at.system, told.run_id);
  expect(task).toMatchObject({ runs: 4, turns: 4, tool_errors: 0 });
  expect(taken(task.usage)).toBe(sum(told));

  const ask = await signedIn(await startPage(shop));
  const answer = await ask(`/api/v1/runs/${told.run_id}/costs`);
  expect(((await answer.json()) as { data: RunCosts }).data).toEqual(told);
});
