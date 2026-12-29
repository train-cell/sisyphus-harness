/** `costs`: what the tasks of this month have used, for each kind of task (plan §8.5, H8 "Accounting across the whole run"). */
import { isOutside } from "@harness/orchestrator";
import { BRAND, type KernelClient, type MethodResults, type RouteRecord } from "@harness/protocol";
import { type CostRow, costReport } from "@harness/router";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { findRun, leaderOf, lessonTries } from "../runs.ts";
import { type CostsTold, costsText } from "../show/costs.ts";
import { runCostsText } from "../show/run-costs.ts";
import { costsOfRun, isUnpriced } from "../work/split.ts";
import { setupOfRun } from "../work/story.ts";

const PAGE = 100;
/** More tasks than this in a month are not added up here, and the answer says so. */
const MOST = 2_000;

export const costs: Command = {
  name: "costs",
  places: [],
  options: { run: { type: "string" } },
  summary: "what the tasks of this month have cost, by kind of task",
  help: `  --run RUN       one task: what its requests were for. RUN is an ID, the beginning of one, or "last"
Every try counts, also a failed one. A task is finished when one of its checks has passed.
What nobody knows is shown as unknown, and never as zero. Prices are in config/models.json, and the limits in config/limits.json of the app folder.
Why a task went as it did: ${BRAND.command} explain RUN`,
  async run({ given, output, kernel, look }) {
    const typed = textOf(given, "run");
    if (typed !== undefined) {
      const system = await kernel.system();
      const spent = await costsOfRun(system, await findRun(system, typed));
      output.result(spent, () => runCostsText(spent, look));
      return EXIT.success;
    }
    const told = kernel.hasHome ? await costsOf(await kernel.system()) : NOTHING;
    output.result(told, () => costsText(told, look));
    return EXIT.success;
  },
};

/** What is known in a home that nobody has used: no task, and nothing to add up. */
export const NOTHING: CostsTold = {
  since: null,
  report: costReport([], 0),
  isWhole: true,
  shared: { tokens: 0, usd: 0 },
  at_most_tokens: 0,
  later_day: null,
  limits: [],
  keys: [],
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
  const tasks = records.map(({ charged }) => charged);
  // What belongs to no single task: trials, indexes and work in the background. After a clock that was wrong the kernel counts more
  // than this month, so the difference would say nothing.
  const isComparable = isWhole && budget.later_month === null;
  const shared = isComparable ? sharedOf(month, tasks) : { tokens: null, usd: null };
  const [newest] = records;
  const setup = newest === undefined ? null : await setupOfRun(system, newest.decision.run_id);
  return {
    since,
    report: costReport(rows, shared.usd),
    isWhole,
    shared,
    at_most_tokens: month.uncertain_tokens,
    later_day: budget.later_month ?? budget.later_day,
    limits: budget.limits,
    keys: severalOf(budget.keys),
    adds: setup?.adds ?? null,
  };
}

type KeyUses = MethodResults["guards.owner_budget"]["keys"];

/** A provider with one key has nothing to tell apart. */
const severalOf = (keys: KeyUses): KeyUses =>
  [...Map.groupBy(keys, ({ provider_id }) => provider_id).values()]
    .filter((all) => all.length > 1)
    .flat();

/** Less than any price, and more than the error of adding up. */
const NOTHING_USD = 1e-9;

/**
 * What is left of a month without its tasks. Both count an uncertain request with the most that it can have cost, so the difference
 * is a cost only when every uncertain request belongs to a task, or when nothing is left.
 */
export function sharedOf(
  month: MethodResults["guards.owner_budget"]["month"],
  tasks: readonly RouteRecord["charged"][],
): { readonly tokens: number; readonly usd: number | null } {
  const sum = (value: (task: RouteRecord["charged"]) => number) =>
    tasks.reduce((all, task) => all + value(task), 0);
  const uncertain = month.reserved_tokens + month.uncertain_tokens;
  const tokens = Math.max(0, uncertain + month.settled_tokens - sum((task) => task.tokens));
  const isBounded =
    month.unknown_cost_entries === 0 && tasks.every((task) => task.cost_usd_at_most !== null);
  if (!isBounded) return { tokens, usd: null };
  const most = month.cost_known_usd - sum((task) => task.cost_usd_at_most ?? 0);
  if (most < NOTHING_USD) return { tokens, usd: 0 };
  return { tokens, usd: uncertain > sum((task) => task.uncertain_tokens) ? null : most };
}

async function monthOf(system: Pick<KernelClient, "call">, since: string) {
  const records: RouteRecord[] = [];
  // What the tries of a lesson have used is in the month, and stands there as work that belongs to no task.
  const seen = new Set(await lessonTries(system));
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
      isUnpriced: !isHidden && isUnpriced({ decision, charged }),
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
