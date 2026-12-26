/**
 * Where a run comes from stands in each turn of its trace (plan §15: "a cron run, a trial, … has its trace, with its own origin_id"). The
 * job is started by the worker of `packages/cron`, with its clean environment and as a program of its own. The trial is one of a lesson.
 */
import { join } from "node:path";
import { ProcessWorker } from "@harness/cron";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { hookAt } from "../support/guards.ts";
import { corrects, IN_GREEK, wentWrong } from "../support/lessons.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import type { Span } from "./spans.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");
let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterEach(() => vi.unstubAllEnvs());
afterAll(() => shop.close());

const listed = async () => (await shop.at.system.call("run.list", {})).runs;

/** Of each turn of a run: where it comes from, and through what. */
async function rootsOf(trace_id: string) {
  const spans = (await shop.at.system.call("ledger.query_trace", {
    trace_id,
  })) as unknown as Span[];
  return spans
    .filter(({ name }) => name === "harness.turn")
    .map(({ attributes }) => [attributes.origin_id, attributes.surface]);
}

it("a job of the clock says so in every turn, and a run of the person beside it says that it is theirs", async () => {
  await shop.scene([bash("true"), says(text("Έγινε η δουλειά."))]);
  const worker = new ProcessWorker({
    command: [process.execPath, PROGRAM, "run", "Κοίτα το έργο"],
    env: shop.env,
  });
  const contract = { project: { root: shop.root } } as never;
  const work = {
    ...{ format: "cron_work/1", contract, model_profile: "small", worktree: null },
    repo_root: shop.root,
  } as const;
  expect(await worker.start(work).done).toMatchObject({ code: 0 });
  const [job] = await listed();
  expect(job?.origin_id).toBe("cron_run");
  expect(await rootsOf(job?.run_id ?? "")).toEqual([
    ["cron_run", "tui"],
    ["cron_run", "tui"],
  ]);

  await shop.modelSays([says(text("Γεια."))]);
  expect((await shop.cli(["run", "Πες γεια"])).exit).toBe(0);
  const [own] = await listed();
  expect(own?.origin_id).toBe("user");
  expect(await rootsOf(own?.run_id ?? "")).toEqual([["user", "tui"]]);
});

it("a word that nobody knows starts nothing", async () => {
  const server = await shop.modelSays([says(text("Δεν θα το πω."))]);
  const before = await listed();
  vi.stubEnv("HARNESS_ORIGIN", "user_but_better");
  const said = await shop.cli(["run", "Πες γεια"]);
  expect(said.exit).toBe(2);
  expect(said.err).toContain("HARNESS_ORIGIN is user_but_better");
  expect(server.player.requests).toHaveLength(0);
  expect(await listed()).toEqual(before);
});

it("a trial of a lesson has its own trace, which says that nobody sat there", async () => {
  await wentWrong(shop);
  await corrects(shop, IN_GREEK);
  const trials = (await listed()).filter(({ origin_id }) => origin_id === "replay");
  expect(trials.length).toBeGreaterThan(0);
  for (const { run_id } of trials) {
    const roots = await rootsOf(run_id);
    expect(roots.length).toBeGreaterThan(0);
    for (const root of roots) expect(root).toEqual(["replay", "eval"]);
  }
});

it("a hook that fails in a job of the clock is written down as one of that job, and not of the person", async () => {
  await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγινε."))]);
  await hookAt(
    shop,
    { id: "breaks", event: "PreToolUse", security: false },
    "() => { throw new Error('χάλασε'); }",
  );
  const since_utc = new Date(0).toISOString();
  const failures = async () => {
    const all = await shop.at.system.call("ledger.query_telemetry", { since_utc, limit: 500 });
    return all
      .filter(({ failure_class }) => failure_class === "hook_error")
      .map(({ origin_id }) => origin_id);
  };
  vi.stubEnv("HARNESS_ORIGIN", "cron_run");
  await shop.cli(["run", "Γράψε το β.txt"]);
  expect(await failures()).toEqual(["cron_run"]);
  vi.unstubAllEnvs();
  await shop.modelSays([writes("γ.txt", "τρία\n"), says(text("Έγινε."))]);
  await shop.cli(["run", "Γράψε το γ.txt"]);
  expect((await failures()).toSorted()).toEqual(["cron_run", "user"]);
});
