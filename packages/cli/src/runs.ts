/** Finds a run by what a person has typed: its ID, the beginning of it, or `last`. */
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractTypes, KernelClient, RunSummary } from "@harness/protocol";
import { UsageError } from "./errors.ts";

type Run = ContractTypes["Run"];

const SHORTEST = 4;
/** The most that the kernel lists at once. */
const MOST = 500;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export async function findRun(kernel: KernelClient, typed: string): Promise<string> {
  if (typed === "last") {
    // Work of the harness itself is not what a person means, however much of it came after.
    const { runs } = await kernel.call("run.list", { origin_id: "user", limit: 1 });
    const [own] = runs;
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
async function firstOf(kernel: Pick<KernelClient, "call">, run: Run): Promise<Run> {
  let at = run;
  while (at.parent_run_id !== undefined)
    at = await kernel.call("run.get", { run_id: at.parent_run_id });
  return at;
}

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
