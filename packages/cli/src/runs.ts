/** Finds a run by what a person has typed: its ID, the beginning of it, or `last`. */
import type { KernelClient, RunSummary } from "@harness/protocol";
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

/** Enough of the ID to type. The kernel's own IDs begin with the same word. */
export const shortId = (run: Pick<RunSummary, "run_id">): string =>
  run.run_id.replace(/^run-(?=[0-9a-f]{12})/, "").slice(0, 12);
