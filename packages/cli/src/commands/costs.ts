/** `costs`: what the tasks of this month have used, for each kind of task (plan §8.5, H8 "Accounting across the whole run"). */
import { isOutside } from "@harness/orchestrator";
import { BRAND, type KernelClient, type RouteRecord } from "@harness/protocol";
import { type CostRow, costReport } from "@harness/router";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { leaderOf } from "../runs.ts";
import { type CostsTold, costsText } from "../show/costs.ts";
import { setupOfRun } from "../work/story.ts";

const PAGE = 100;
/** More tasks than this in a month are not added up here, and the answer says so. */
const MOST = 2_000;

export const costs: Command = {
  name: "costs",
  places: [],
  options: {},
  summary: "what the tasks of this month have cost, by kind of task",
  help: `Every try counts, also a failed one. A task is finished when one of its checks has passed.
What nobody knows is shown as unknown, and never as zero. Prices are in config/models.json, and the limits in config/limits.json of the app folder.
One task: ${BRAND.command} explain RUN`,
  async run({ output, kernel, look }) {
    const told = kernel.hasHome ? await costsOf(await kernel.system()) : NOTHING;
    output.result(told, () => costsText(told, look));
    return EXIT.success;
  },
};

const NOTHING: CostsTold = {
  since: null,
  report: costReport([], 0),
  isWhole: true,
  shared: { tokens: 0, usd: 0 },
  at_most_tokens: 0,
  limits: [],
  adds: null,
};

/** Asks about nothing that would be sent, so it says only what was used. */
const NO_WISH = { provider_id: "none", tokens_high: 0, cost_usd_high: 0 };

export async function costsOf(system: Pick<KernelClient, "call">): Promise<CostsTold> {
  // The kernel counts days and months in UTC, so that no change of the clock on the wall gives a day twice.
  const since = `${new Date().toISOString().slice(0, 7)}-01`;
  const { records, isWhole } = await monthOf(system, since);
  const budget = await system.call("guards.owner_budget", NO_WISH);
  const rows = await rowsOf(system, records);
  const { month } = budget;
  const usedByTasks = {
    tokens: records.reduce((sum, { charged }) => sum + charged.tokens, 0),
    usd: records.reduce((sum, { charged }) => sum + (charged.cost_usd ?? 0), 0),
  };
  const isKnown = isWhole && month.unknown_cost_entries === 0;
  const all = month.reserved_tokens + month.settled_tokens + month.uncertain_tokens;
  // What belongs to no single task: trials, indexes and work in the background.
  const shared = {
    tokens: isWhole ? Math.max(0, all - usedByTasks.tokens) : null,
    usd: isKnown ? Math.max(0, month.cost_known_usd - usedByTasks.usd) : null,
  };
  const [newest] = records;
  const setup = newest === undefined ? null : await setupOfRun(system, newest.decision.run_id);
  return {
    since,
    report: costReport(rows, shared.usd),
    isWhole,
    shared,
    at_most_tokens: month.uncertain_tokens,
    limits: budget.limits,
    adds: setup?.adds ?? null,
  };
}

async function monthOf(system: Pick<KernelClient, "call">, since: string) {
  const records: RouteRecord[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: { items: RouteRecord[]; next_cursor?: string | null } = await system.call(
      "route.list",
      { limit: PAGE, cursor },
    );
    for (const record of page.items) {
      if (record.decided_utc < since) return { records, isWhole: true };
      // A run whose model was changed on the way has several decisions and one cost.
      if (seen.has(record.decision.run_id)) continue;
      seen.add(record.decision.run_id);
      records.push(record);
    }
    cursor = page.next_cursor ?? null;
  } while (cursor !== null && records.length < MOST);
  return { records, isWhole: cursor === null };
}

async function rowsOf(
  system: Pick<KernelClient, "call">,
  records: readonly RouteRecord[],
): Promise<CostRow[]> {
  const rows = new Map<string, Open>();
  const leaders = new Map<string, string>();
  for (const { decision, is_verified, wall_ms, charged } of records) {
    const run = await system.call("run.get", { run_id: decision.run_id });
    // A run that still works has no receipt, and until then nobody knows what it read.
    const usage = run.receipt?.usage;
    // What a program of somebody else has cost is in no charge of the kernel.
    const isHidden =
      run.contract.privacy.allowed_providers.some(isOutside) && usage?.output_tokens == null;
    rows.set(run.run_id, {
      taskClass: decision.task_class,
      isVerified: is_verified,
      inputFresh: usage?.input_uncached_tokens ?? null,
      inputCached: usage?.input_cached_tokens ?? null,
      output: usage?.output_tokens ?? null,
      wallMs: wall_ms,
      usd: isHidden ? null : charged.cost_usd,
    });
    const leader = await leaderOf(system, run);
    if (leader !== null) leaders.set(run.run_id, leader);
  }
  // The receipt of a run that leads others has what all of them have used. Whoever has a row of its own is counted there.
  for (const [run_id, leader] of leaders) {
    const [own, all] = [rows.get(run_id), rows.get(leader)];
    if (own === undefined || all === undefined) continue;
    for (const name of ["inputFresh", "inputCached", "output"] as const)
      all[name] = less(all[name], own[name]);
  }
  return [...rows.values()];
}

type Open = { -readonly [K in keyof CostRow]: CostRow[K] };

const less = (all: number | null, part: number | null): number | null =>
  all === null || part === null ? null : Math.max(0, all - part);
