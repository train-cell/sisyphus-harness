/** Finds a run by what a person has typed: its ID, the beginning of it, or `last`. */
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractTypes, KernelClient, RunSummary } from "@harness/protocol";
import { UsageError } from "./errors.ts";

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
    return own.run_id;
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
  run: Pick<ContractTypes["Run"], "run_id" | "session_id" | "receipt">,
): Promise<string | null> {
  const { run_id, session_id, receipt } = run;
  if (receipt?.terminal_state !== "failed") return null;
  const { runs } = await kernel.call("run.list", { session_id, limit: 500 });
  const next = runs.find(
    (one) => one.parent_run_id === run_id && one.created_at >= receipt.finished_utc,
  );
  return next?.run_id ?? null;
}

/**
 * The limits of a task. A run that took it over has only what the ones before it have left, and the next task of the conversation gets all
 * of them again.
 */
export async function limitsOf(
  kernel: Pick<KernelClient, "call">,
  run: Pick<ContractTypes["Run"], "run_id" | "parent_run_id" | "contract">,
): Promise<ContractTypes["BudgetCaps"]> {
  for (let at = run; ; ) {
    if (at.parent_run_id === undefined) return at.contract.caps;
    const above = await kernel.call("run.get", { run_id: at.parent_run_id });
    if ((await followerOf(kernel, above)) !== at.run_id) return at.contract.caps;
    at = above;
  }
}

/** The next run begins a moment after the first one has ended, and only when there was somebody else to ask. */
export async function takenOver(
  kernel: Pick<KernelClient, "call">,
  run: ContractTypes["Run"],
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
