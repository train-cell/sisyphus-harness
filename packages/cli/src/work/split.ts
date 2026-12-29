/**
 * What the requests of one task were for (plan §15 "What each receipt shows"), read from the record of its run and of every run below it.
 * The command `costs --run` and the page read it here, so both say the same. The rules themselves are in the runtime (`splitOf`).
 */
import type { RunCosts } from "@harness/bff";
import type { ContractTypes, KernelClient, RouteRecord, RunSummary } from "@harness/protocol";
import { type Asked, askedOf, type Duty, missesOf, type SplitRun, splitOf } from "@harness/runtime";
import { everyRun, hasEnded } from "../runs.ts";
import { spansOf } from "./spans.ts";

type Reads = Pick<KernelClient, "call">;
type Run = ContractTypes["Run"];
type RunEvent = ContractTypes["RunEvent"];

const PAGE = 500;
/** More runs than so many below one task are not read, and the answer says so. */
const MOST_RUNS = 200;

/** Work of the harness on itself. No task of a person comes from there. */
const LEARNS: ReadonlySet<string> = new Set([
  ...["replay", "eval_run", "evolve_trial", "growth_trial", "curator_job"],
]);

/** What a step of a task is for, by its key on the board. Every other one is work. */
function dutyOfStep(key: string): Duty {
  if (key === "plan" || key === "split") return "planning";
  if (key === "review" || key.startsWith("look:")) return "checks";
  return key === "repair" ? "retries" : "work";
}

/**
 * Whether a model on this computer did all of it, so that there is no price (plan §11.3 "local work is never reported as free"). A run whose
 * model was changed on the way to or from one with a price has a cost.
 */
export const isUnpriced = ({ decision, charged }: Pick<RouteRecord, "decision" | "charged">) =>
  charged.cost_usd === 0 &&
  decision.eligible.some(({ route_id, local }) => local && route_id === decision.selected);

export async function costsOfRun(system: Reads, run_id: string): Promise<RunCosts> {
  const run = await system.call("run.get", { run_id });
  const { origin, below, isMore } = await runsBelow(system, run);
  const first: Duty =
    origin !== undefined && LEARNS.has(origin)
      ? "learning"
      : run.contract.mode === "plan"
        ? "planning"
        : "work";

  const duties = new Map<string, Duty>([[run_id, first]]);
  const read: SplitRun[] = [];
  const asked: Asked[] = [];
  const decisions: RunCosts["decisions"][number][] = [];
  const takeovers: RunCosts["takeovers"][number][] = [];
  let isCut = isMore;
  for (const one of [run_id, ...below.map((summary) => summary.run_id)]) {
    const { events, isWhole } = await eventsOf(system, one);
    isCut ||= !isWhole;
    asked.push(...askedOf(events));
    takeovers.push(...events.flatMap(({ payload }) => takeoverIn(one, payload)));
    // Whoever leads a task writes down what it asks each run for, before that run begins.
    for (const { payload } of events) {
      const change = payload as {
        phase?: unknown;
        change?: unknown;
        key?: string;
        run_id?: string;
      };
      if (change.phase !== "board" || change.run_id === undefined) continue;
      if (change.change === "take") duties.set(change.run_id, "work");
      if (change.change === "step") duties.set(change.run_id, dutyOfStep(change.key ?? ""));
    }
    // A run that nobody has on a board was asked to look at something and to say yes or no.
    const duty = first === "learning" ? first : (duties.get(one) ?? "checks");
    read.push({ duty, events, spans: await timesOf(system, one) });
    const { items } = await system.call("route.list", { run_id: one });
    // An agent of a task was chosen with the task, so a decision of its own is there only when somebody made one.
    decisions.push(...items.map((record) => ({ run_id: one, duty, ...chosenIn(record) })));
  }
  const isOpen = run.receipt === undefined || below.some((one) => !hasEnded(one));
  return {
    ...{ run_id, runs: read.length, is_open: isOpen, is_cut: isCut, decisions },
    ...splitOf(read),
    misses: missesOf(asked),
    takeovers,
  };
}

/** The event of a request that went on with another key of its provider. */
function takeoverIn(run_id: string, payload: unknown): RunCosts["takeovers"][number][] {
  const { phase, key, instead_of, reason, rests_until } = payload as Record<string, unknown>;
  if (phase !== "retry" || typeof key !== "string" || typeof instead_of !== "string") return [];
  const until = typeof rests_until === "string" ? rests_until : null;
  return [{ run_id, key, instead_of, reason: String(reason), until }];
}

/** The model by its name. The decision itself has only the number of the way to it. */
export function chosenIn({ decision }: RouteRecord): {
  step: number;
  model: string;
  reason: string;
} {
  const { eligible, selected, reason, step } = decision;
  const way = eligible.find(({ route_id }) => route_id === selected);
  const model = way === undefined ? selected : `${way.provider_id}/${way.model_id}`;
  return { step, model, reason };
}

interface Family {
  readonly origin: RunSummary["origin_id"] | undefined;
  /** Everybody who worked for the run, the oldest first. */
  readonly below: readonly RunSummary[];
  readonly isMore: boolean;
}

/** Whoever took the task over after the end of the run works for the task, and not for this run: its receipt was written before. */
async function runsBelow(system: Reads, run: Run): Promise<Family> {
  const during = {
    ...{ project_id: run.contract.project.project_id, since: run.created_at, limit: PAGE },
    ...(run.receipt === undefined ? {} : { until: run.receipt.finished_utc }),
  };
  const all = await everyRun(system, during);
  const ids = new Set([run.run_id]);
  const below = all.filter(({ run_id, parent_run_id }) => {
    const isBelow = parent_run_id !== null && ids.has(parent_run_id);
    if (isBelow) ids.add(run_id);
    return isBelow;
  });
  const origin = all.find(({ run_id }) => run_id === run.run_id)?.origin_id;
  return { origin, below: below.slice(0, MOST_RUNS), isMore: below.length > MOST_RUNS };
}

/** `isWhole` is false when the first events are gone: then what they said is in no number. */
export async function eventsOf(
  system: Reads,
  run_id: string,
): Promise<{ readonly events: readonly RunEvent[]; readonly isWhole: boolean }> {
  const events: RunEvent[] = [];
  let isWhole = true;
  for (let after_seq = 0; ; ) {
    const page = await system.call("run.events", { run_id, after_seq, limit: PAGE });
    if (page.reset !== undefined) isWhole = false;
    events.push(...page.events);
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) return { events, isWhole };
  }
}

async function timesOf(system: Reads, run_id: string): Promise<SplitRun["spans"]> {
  const spans = await spansOf(system, run_id);
  return spans.map(({ name, attributes, start_ns, end_ns }) => ({
    ...{ name, start_ns, end_ns },
    attributes: (attributes ?? {}) as Readonly<Record<string, unknown>>,
  }));
}
