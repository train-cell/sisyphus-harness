/**
 * The numbers of `sessions stats`: runs, time, tokens and money, and how each run ended, read from the ledger (extras §2). What nobody
 * reported is unknown and is never counted as 0: a run without its receipt, and a number of the receipt that is null, stay unknown.
 */
import { basename } from "node:path";
import type { ContractTypes, KernelClient, RouteRecord } from "@harness/protocol";
import type { Counted } from "@harness/router";
import { ASIDE } from "@harness/runtime";
import { localDayOf } from "../local-day.ts";
import { everyRun, hasEnded, isNoTask } from "../runs.ts";
import { isUndone } from "../undone.ts";
import { chosenIn, isUnpriced } from "./split.ts";

type Receipt = ContractTypes["ResultReceipt"];

const PAGE = 100;
/** More routes than this in the window are not read, and their runs count as unknown models. */
const MOST_ROUTES = 5_000;
const RUNS_AT_ONCE = 500;
const SESSIONS_AT_ONCE = 500;
const ENDED = ["succeeded", "failed", "cancelled", "budget_exhausted"] as const;

/** `undone`: nothing has failed, and nothing was done, because a question had no answer. It is not counted as succeeded. */
export type EndKey = (typeof ENDED)[number] | "undone" | "open";
export type Ends = Readonly<Record<EndKey, number>>;

/** What a receipt says of its tokens. Each count is null when nobody reported it. */
export interface UsageOf {
  readonly input_uncached_tokens?: number | null;
  readonly input_cached_tokens?: number | null;
  readonly output_tokens?: number | null;
}

/**
 * One run of a conversation, as far as the ledger says it. `model` is the provider and model of its newest decision. `usd` is what its
 * route was charged, the same figure as `costs` takes: null while the run has not ended, and when nobody knows it.
 */
export interface StatsRun {
  readonly run_id: string;
  readonly session_id: string;
  readonly project_id: string;
  readonly state: string;
  readonly state_reason?: string | null;
  readonly model: string | null;
  /** When it began. Its receipt says it only at its end. */
  readonly created_at: string;
  readonly started_utc: string | null;
  readonly finished_utc: string | null;
  readonly usage: UsageOf | null;
  readonly usd: number | null;
  /** A model on this computer did it, so there is no price (`isUnpriced` of `costs`). */
  readonly isUnpriced?: boolean;
}

export interface Group {
  /** The ID that is counted by: a project ID, or a model as `provider/model`. Null for runs with no model. */
  readonly key: string | null;
  readonly label: string;
  readonly runs: number;
  readonly conversations: number;
  readonly ends: Ends;
  readonly time_ms: Counted;
  readonly tokens: Counted;
  readonly usd: Counted;
  /** So many of the runs have no price. */
  readonly unpriced: number;
}

export interface Summary extends Omit<Group, "key" | "label"> {
  readonly projects: readonly Group[];
  readonly models: readonly Group[];
  /** By the day of this computer on which a run began (`2026-12-28`), the newest first. A day without a run is not there. */
  readonly by_day: readonly Group[];
}

const NO_ENDS: Ends = {
  ...{ succeeded: 0, undone: 0, failed: 0, cancelled: 0, budget_exhausted: 0, open: 0 },
};
const NONE: Counted = { sum: 0, unknown: 0 };

const endOf = (run: Pick<StatsRun, "state" | "state_reason">): EndKey => {
  if (isUndone(run)) return "undone";
  return (ENDED as readonly string[]).includes(run.state) ? (run.state as EndKey) : "open";
};

const add = (counted: Counted, value: number | null | undefined): Counted =>
  typeof value === "number"
    ? { sum: counted.sum + value, unknown: counted.unknown }
    : { sum: counted.sum, unknown: counted.unknown + 1 };

function msOf({ started_utc, finished_utc }: StatsRun): number | null {
  if (started_utc === null || finished_utc === null) return null;
  const ms = Date.parse(finished_utc) - Date.parse(started_utc);
  return Number.isFinite(ms) ? ms : null;
}

/** Fresh, cached and written tokens together, as the kernel counts them for a limit. Null when one of the three is unknown. */
function tokensOf(usage: UsageOf | null): number | null {
  if (usage === null) return null;
  const parts = [usage.input_uncached_tokens, usage.input_cached_tokens, usage.output_tokens];
  if (!parts.every((part): part is number => typeof part === "number")) return null;
  return parts.reduce((all, part) => all + part, 0);
}

function groupOf(key: string | null, label: string, runs: readonly StatsRun[]): Group {
  const ends: Record<EndKey, number> = { ...NO_ENDS };
  let time = NONE;
  let tokens = NONE;
  let usd = NONE;
  for (const run of runs) {
    ends[endOf(run)] += 1;
    time = add(time, msOf(run));
    tokens = add(tokens, tokensOf(run.usage));
    usd = add(usd, run.usd);
  }
  return {
    key,
    label,
    runs: runs.length,
    conversations: new Set(runs.map(({ session_id }) => session_id)).size,
    ends,
    time_ms: time,
    tokens,
    usd,
    unpriced: runs.filter((run) => run.isUnpriced === true).length,
  };
}

/** Groups by one key, the largest first and then by name. */
function byKey(
  runs: readonly StatsRun[],
  keyOf: (run: StatsRun) => string | null,
  labelOf: (key: string | null) => string,
): Group[] {
  const members = new Map<string | null, StatsRun[]>();
  for (const run of runs) {
    const key = keyOf(run);
    members.set(key, [...(members.get(key) ?? []), run]);
  }
  return [...members]
    .map(([key, of]) => groupOf(key, labelOf(key), of))
    .sort((a, b) => b.runs - a.runs || a.label.localeCompare(b.label));
}

/** The totals, and the runs by project, by model and by day. `names` gives a project the name of its folder. */
export function statsOf(
  runs: readonly StatsRun[],
  names: ReadonlyMap<string, string> = new Map(),
): Summary {
  const total = groupOf(null, "all", runs);
  return {
    runs: total.runs,
    conversations: total.conversations,
    ends: total.ends,
    time_ms: total.time_ms,
    tokens: total.tokens,
    usd: total.usd,
    unpriced: total.unpriced,
    projects: byKey(
      runs,
      ({ project_id }) => project_id,
      (key) => (key === null ? "unknown" : (names.get(key) ?? key)),
    ),
    models: byKey(
      runs,
      ({ model }) => model,
      (key) => key ?? "unknown",
    ),
    by_day: byKey(
      runs,
      ({ created_at }) => localDayOf(new Date(created_at)),
      (key) => key ?? "unknown",
    ).sort((a, b) => b.label.localeCompare(a.label)),
  };
}

/** The runs of every conversation since `since` (an ISO time), read from the kernel. Rewinds and the asides are not tasks, and are left out. */
export async function summaryOf(
  system: Pick<KernelClient, "call">,
  since: string,
): Promise<Summary> {
  const listed = await everyRun(system, { origin_id: "user", since, limit: RUNS_AT_ONCE });
  const own = listed.filter((run) => !isNoTask(run) && !run.session_id.startsWith(ASIDE));

  const receipts = new Map<string, Receipt>();
  for (const run of own) {
    if (!hasEnded(run)) continue;
    const { receipt } = await system.call("run.receipt", { run_id: run.run_id });
    if (receipt !== null) receipts.set(run.run_id, receipt);
  }

  // The newest decision of a run is the model that it has now, and the charge of that route is what the run has cost (as `costs` counts it).
  const modelOf = new Map<string, string>();
  const chargeOf = new Map<string, number | null>();
  const unpriced = new Set<string>();
  let cursor: string | null = null;
  let read = 0;
  let isOld = false;
  while (!isOld && read < MOST_ROUTES) {
    const page: { items: RouteRecord[]; next_cursor?: string | null } = await system.call(
      "route.list",
      { limit: PAGE, cursor },
    );
    for (const record of page.items) {
      if (record.decided_utc < since) {
        isOld = true;
        break;
      }
      read += 1;
      const id = record.decision.run_id;
      if (modelOf.has(id)) continue;
      modelOf.set(id, chosenIn(record).model);
      chargeOf.set(id, record.charged.cost_usd);
      if (isUnpriced(record)) unpriced.add(id);
    }
    cursor = page.next_cursor ?? null;
    if (cursor === null) break;
  }

  const names = new Map<string, string>();
  const { sessions } = await system.call("ledger.session_list", { limit: SESSIONS_AT_ONCE });
  for (const { project_id, repo_root } of sessions) {
    if (project_id === null || repo_root === null || names.has(project_id)) continue;
    names.set(project_id, basename(repo_root) || project_id);
  }

  const runs = own.map((run): StatsRun => {
    const receipt = receipts.get(run.run_id);
    return {
      run_id: run.run_id,
      session_id: run.session_id,
      project_id: run.project_id,
      state: run.state,
      state_reason: run.state_reason,
      model: modelOf.get(run.run_id) ?? null,
      created_at: run.created_at,
      started_utc: receipt?.started_utc ?? null,
      finished_utc: receipt?.finished_utc ?? null,
      usage: receipt?.usage ?? null,
      usd: hasEnded(run) ? (chargeOf.get(run.run_id) ?? null) : null,
      isUnpriced: hasEnded(run) && unpriced.has(run.run_id),
    };
  });
  return statsOf(runs, names);
}
