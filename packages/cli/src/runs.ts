/** Finds a run by what a person has typed: its ID, the beginning of it, or `last`. */
import { setTimeout as sleep } from "node:timers/promises";
import {
  BRAND,
  type ContractTypes,
  type KernelClient,
  type MethodParams,
  type MethodResults,
  type RunSummary,
} from "@harness/protocol";
import { UsageError } from "./errors.ts";
import { localTime } from "./show/look.ts";
import { isUndone } from "./undone.ts";

type Run = ContractTypes["Run"];
type Receipt = ContractTypes["ResultReceipt"];

const SHORTEST = 4;
/** The most that the kernel lists at once. */
const MOST = 500;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * A rewind is a run of its own, and the list of the kernel does not say what a run is for. So its goal says it: these words, the ID and
 * nothing more. A person who writes about a rewind writes more than that.
 */
const REWIND = "Rewind of run ";
export const rewindGoal = (run: Pick<RunSummary, "run_id">): string => `${REWIND}${shortId(run)}`;
export const isRewind = ({ goal }: Pick<RunSummary, "goal">): boolean =>
  goal.startsWith(REWIND) && /^[\w.:-]{1,12}$/.test(goal.slice(REWIND.length));

/** A command that the person runs with `!` is a run of its own too, as a rewind is, and its goal says so (M1.9, point 2). */
const COMMAND = "! ";
export const commandGoal = (command: string): string => `${COMMAND}${command}`;
export const commandIn = (goal: string): string => goal.slice(COMMAND.length);
export const isCommandOfPerson = ({ goal }: Pick<RunSummary, "goal">): boolean =>
  goal.startsWith(COMMAND);
/** What a person asks a model for can begin with the same two signs. Its space is another one from here on, which looks the same. */
export const taskGoal = (goal: string): string =>
  goal.startsWith(COMMAND) ? `!\u00a0${goal.slice(COMMAND.length)}` : goal;
/** A run that is no task of the person: a rewind, or a command that the person ran with `!`. A task goes on from a task, never from these. */
export const isNoTask = (run: Pick<RunSummary, "goal">): boolean =>
  isRewind(run) || isCommandOfPerson(run);

const HAS_ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);

export const hasEnded = ({ state }: Pick<RunSummary, "state">): boolean => HAS_ENDED.has(state);

/**
 * Its program is gone, and that is what a person has to hear. Of a run that reconciles something else counts more: nobody knows what became of a
 * change. The program that saw this has told it and left, so nobody works on that run either.
 */
const isGone = ({ state, is_lost }: Pick<RunSummary, "state" | "is_lost">): boolean =>
  is_lost && state !== "reconciling";

/** The state in words. In the record a run whose program is gone still works, so the kernel says it beside the state. */
export const stateWords = (
  run: Pick<RunSummary, "state" | "is_lost"> & Partial<Pick<RunSummary, "state_reason">>,
): string =>
  isGone(run)
    ? "program gone"
    : isUndone(run)
      ? "not done: no answer"
      : run.state.replaceAll("_", " ");

/** As what a run has ended, and when, for a person who wants something of it that it cannot do any more. */
export function endWords({ state, receipt }: Pick<Run, "state" | "receipt">): string {
  const said = stateWords({ state, state_reason: receipt?.state_reason ?? null, is_lost: false });
  return receipt === undefined ? said : `${said}, ${localTime(receipt.finished_utc)}`;
}

/** The state of a run that has not ended, for a person who looks at this one run, with the way on when nobody works on it. */
export const openStateText = (run: Pick<RunSummary, "run_id" | "state" | "is_lost">): string => {
  if (!run.is_lost) return `State: ${run.state.replaceAll("_", " ")}`;
  const what = isGone(run)
    ? "its program has ended without a word"
    : "nobody knows how one of its actions has ended";
  return `State: ${what}. To go on with it: ${BRAND.command} resume ${shortId(run)}`;
};

/** The harness gives the conversations of its accounts this word for a model: they hold the money of a trial, and nobody speaks in them. */
export const NO_MODEL = "none";

/**
 * Runs as a person has to hear of them. The kernel tells an account of the harness as lost, because it would give that run to whoever asks. But no
 * program was ever at work there, so none is gone, and there is nothing to go on with.
 */
export async function withoutLostAccounts<One extends Pick<RunSummary, "session_id" | "is_lost">>(
  system: Pick<KernelClient, "call">,
  runs: readonly One[],
): Promise<readonly One[]> {
  const accounts = new Set<string>();
  for (const session_id of new Set(
    runs.filter((run) => run.is_lost).map((run) => run.session_id),
  )) {
    const { model_profile } = await system.call("ledger.session_get", { session_id });
    if (model_profile === NO_MODEL) accounts.add(session_id);
  }
  return runs.map((run) => (accounts.has(run.session_id) ? { ...run, is_lost: false } : run));
}

/** `last` is the last work of the person. `wanted` says what else it can mean: a rewind is a run too, and no work. */
export async function findRun(
  kernel: KernelClient,
  typed: string,
  wanted: (run: RunSummary) => boolean = (run) => !isNoTask(run),
): Promise<string> {
  if (typed === "last") {
    // Work of the harness itself is not what a person means, however much of it came after.
    const { runs } = await kernel.call("run.list", { origin_id: "user", limit: MOST });
    const own = runs.find(wanted);
    if (own === undefined) throw new UsageError("there is no run yet");
    return (await taskOf(kernel, own.run_id)).run_id;
  }
  if (!ID.test(typed)) throw new UsageError(`"${typed}" is no ID of a run`);
  const { runs } = await kernel.call("run.list", { limit: MOST });
  if (runs.some((run) => run.run_id === typed)) return typed;
  const like =
    typed.length < SHORTEST
      ? []
      : runs.filter((run) => shortId(run).startsWith(typed) || run.run_id.startsWith(typed));
  const [only, second] = like;
  if (second !== undefined) {
    throw new UsageError(`"${typed}" is the beginning of ${like.length} runs. Type more of it`);
  }
  // A run that is older than the list is found by its whole ID. The kernel says so when there is none.
  return only?.run_id ?? (await kernel.call("run.get", { run_id: typed })).run_id;
}

/** What a person means by an ID that they have typed: the one that is called so, or else all that begin with it. More than one is no answer. */
export function meantBy<One extends { readonly session_id: string }>(
  all: readonly One[],
  typed: string,
): readonly One[] {
  const whole = all.find(({ session_id }) => session_id === typed);
  return whole === undefined
    ? all.filter(({ session_id }) => session_id.startsWith(typed))
    : [whole];
}

/** The newest runs in which the harness has tried a lesson for itself. They are no task of the person, and what they used is of no task. */
export async function lessonTries(
  kernel: Pick<KernelClient, "call">,
): Promise<ReadonlySet<string>> {
  const { runs } = await kernel.call("run.list", { origin_id: "replay", limit: MOST });
  return new Set(runs.map(({ run_id }) => run_id));
}

/** The run that took a task over when this one had failed. A helper of a run begins while the run works, and is none. */
export async function followerOf(
  kernel: Pick<KernelClient, "call">,
  run: Pick<Run, "run_id" | "session_id" | "receipt">,
): Promise<string | null> {
  const { run_id, session_id, receipt } = run;
  if (receipt?.terminal_state !== "failed") return null;
  const { runs } = await kernel.call("run.list", { session_id, limit: 500 });
  const next = runs.find(
    (one) => one.parent_run_id === run_id && one.created_at >= receipt.finished_utc,
  );
  return next?.run_id ?? null;
}

/** The run with which a task began. Everything that was done for the task stands below it: whoever took it over, and every agent. */
export async function firstOf(kernel: Pick<KernelClient, "call">, run: Run): Promise<Run> {
  let at = run;
  while (at.parent_run_id !== undefined)
    at = await kernel.call("run.get", { run_id: at.parent_run_id });
  return at;
}

/**
 * What the person wants, in their words. The goal of an agent, and of whoever took a task over, has words of other agents and of tools in it,
 * and whoever judges must not read those as the wish of the person.
 */
export const wishOf = async (kernel: Pick<KernelClient, "call">, run_id: string): Promise<string> =>
  (await firstOf(kernel, await kernel.call("run.get", { run_id }))).contract.goal;

/** The run for which this one did a part of a task, or null. Whoever takes a run over begins when that one has ended. */
export async function leaderOf(
  kernel: Pick<KernelClient, "call">,
  run: Run,
): Promise<string | null> {
  for (let at = run; at.parent_run_id !== undefined; ) {
    const above = await kernel.call("run.get", { run_id: at.parent_run_id });
    if (above.receipt === undefined || at.created_at < above.receipt.finished_utc)
      return above.run_id;
    at = above;
  }
  return null;
}

/** The run that stands for the task to which a run belongs: the one that leads it, or the last one that took it over, and never an agent. */
export async function taskOf(kernel: Pick<KernelClient, "call">, run_id: string): Promise<Run> {
  let at = await firstOf(kernel, await kernel.call("run.get", { run_id }));
  for (let next = await followerOf(kernel, at); next !== null; next = await followerOf(kernel, at))
    at = await kernel.call("run.get", { run_id: next });
  return at;
}

/**
 * The limits of a task. A run that took it over has only what the ones before it have left, and the next task of the conversation gets all
 * of them again.
 */
export const limitsOf = async (
  kernel: Pick<KernelClient, "call">,
  run: Run,
): Promise<ContractTypes["BudgetCaps"]> => (await firstOf(kernel, run)).contract.caps;

/**
 * What the runs below this one have used, as far as they have ended. What a run after this one uses is no part of it, and a run that has asked
 * others itself has counted them in its own receipt already.
 */
export async function usesBelow(
  kernel: Pick<KernelClient, "call">,
  { run_id, contract }: Pick<Run, "run_id" | "contract">,
  known: ReadonlyMap<string, Receipt> = new Map(),
): Promise<readonly Receipt["usage"][]> {
  const counted = new Map<string, Receipt | null>();
  const { project_id } = contract.project;
  const { runs } = await kernel.call("run.list", { project_id, limit: MOST });
  // The oldest first, so that whoever took the work of an agent over comes after that agent.
  for (const one of runs.toReversed()) {
    const above = one.parent_run_id;
    if (above === null || (above !== run_id && !counted.has(above))) continue;
    const ended = above === run_id ? null : counted.get(above)?.finished_utc;
    if (ended !== null && (ended === undefined || one.created_at < ended)) continue;
    const receipt =
      known.get(one.run_id) ??
      (await kernel.call("run.receipt", { run_id: one.run_id })).receipt ??
      null;
    counted.set(one.run_id, receipt);
  }
  return [...counted.values()].flatMap((receipt) => receipt?.usage ?? []);
}

/** A run that did something for a task, with its receipt. */
export interface TaskRun {
  readonly run_id: string;
  readonly receipt: Receipt | null;
  /** The receipt of the run that leads it has counted what it used (`usesBelow`). */
  readonly isInReceiptAbove: boolean;
}

interface Placed extends TaskRun {
  /** The run for which this one did a part, or null. Whoever takes the work of an agent over works for the same one (`leaderOf`). */
  readonly leader: Placed | null;
}

/** The end that the kernel gives a run when the one above it has ended. Then that one has counted nothing of it. */
export const ABOVE_ENDED = "above_ended";

/** A receipt counts the runs that had ended when it was written. */
function hasCounted(leader: Placed | null, own: Receipt | null): boolean {
  const all = leader?.receipt ?? null;
  if (all === null || own === null || own.state_reason === ABOVE_ENDED) return false;
  return own.finished_utc <= all.finished_utc;
}

/** Everybody who did something for the task of a run, the first one first: whoever took it over, every agent, and who looked at it later. */
export async function runsOfTask(
  kernel: Pick<KernelClient, "call">,
  run_id: string,
): Promise<readonly TaskRun[]> {
  const first = await firstOf(kernel, await kernel.call("run.get", { run_id }));
  const { project_id } = first.contract.project;
  const since = { project_id, since: first.created_at, limit: MOST };
  const found = new Map<string, Placed>();
  found.set(first.run_id, {
    ...{ run_id: first.run_id, receipt: first.receipt ?? null },
    ...{ isInReceiptAbove: false, leader: null },
  });
  for (const { run_id, parent_run_id, created_at } of await everyRun(kernel, since)) {
    const above = parent_run_id === null ? undefined : found.get(parent_run_id);
    if (above === undefined) continue;
    const receipt = (await kernel.call("run.receipt", { run_id })).receipt ?? null;
    const ended = above.receipt?.finished_utc;
    const leader = ended === undefined || created_at < ended ? above : above.leader;
    found.set(run_id, { run_id, receipt, leader, isInReceiptAbove: hasCounted(leader, receipt) });
  }
  return [...found.values()];
}

/**
 * The agents that have worked for a run, the oldest first: its helpers, whoever does a part of it or judges it, and theirs. Whoever took the
 * run itself over after its end is none of them.
 */
export async function agentsOf(
  kernel: Pick<KernelClient, "call">,
  run_id: string,
): Promise<readonly RunSummary[]> {
  const { contract, created_at, receipt } = await kernel.call("run.get", { run_id });
  const { project_id } = contract.project;
  const family = new Set([run_id]);
  const agents: RunSummary[] = [];
  for (const one of await everyRun(kernel, { project_id, since: created_at, limit: MOST })) {
    const above = one.parent_run_id;
    if (above === null || !family.has(above)) continue;
    if (above === run_id && receipt !== undefined && one.created_at >= receipt.finished_utc)
      continue;
    family.add(one.run_id);
    agents.push(one);
  }
  return agents;
}

/** The oldest first, however many they are. */
export async function everyRun(
  kernel: Pick<KernelClient, "call">,
  wanted: MethodParams["run.list"],
): Promise<readonly RunSummary[]> {
  const all: RunSummary[] = [];
  let cursor: string | null = null;
  do {
    const page: MethodResults["run.list"] = await kernel.call("run.list", {
      ...wanted,
      ...(cursor === null ? {} : { cursor }),
    });
    all.push(...page.runs);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return all.reverse();
}

/** The next run begins a moment after the first one has ended, and only when there was somebody else to ask. */
export async function takenOver(
  kernel: Pick<KernelClient, "call">,
  run: Run,
): Promise<string | null> {
  if (run.receipt?.terminal_state !== "failed") return null;
  const { items } = await kernel.call("route.list", { run_id: run.run_id });
  const hadChoice = items.some(({ decision }) => decision.eligible.length > 1);
  const isJustOver = Date.now() - Date.parse(run.receipt.finished_utc) < WAIT_MS;
  for (let left = hadChoice && isJustOver ? WAIT_MS : 0; ; left -= STEP_MS) {
    const next = await followerOf(kernel, run);
    if (next !== null || left <= 0) return next;
    await sleep(STEP_MS);
  }
}

const WAIT_MS = 3_000;
const STEP_MS = 250;

/** Enough of the ID to type. The kernel's own IDs begin with the same word. */
export const shortId = (run: Pick<RunSummary, "run_id">): string =>
  run.run_id.replace(/^run-(?=[0-9a-f]{12})/, "").slice(0, 12);

/** The events of a run until now, or until one of them, and only what comes after `from`. */
export async function* eventsOf(
  system: Pick<KernelClient, "call">,
  run_id: string,
  last = Number.POSITIVE_INFINITY,
  from = 0,
): AsyncGenerator<ContractTypes["RunEvent"]> {
  for (let after_seq = Math.max(0, from); after_seq < last; ) {
    const page = await system.call("run.events", { run_id, after_seq, limit: 500 });
    for (const event of page.events) if (event.run_seq <= last) yield event;
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) return;
  }
}
