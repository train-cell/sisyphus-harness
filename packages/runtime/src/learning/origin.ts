/** Says whether a run is work of a person. A test, a trial, an evaluation or a job of the harness teaches nothing (H10). */
import type { KernelClient } from "@harness/protocol";
import type { Run } from "../kernel/run-store.ts";

/** The origin that a run was submitted with, for example `user` or `eval_run`. Null when nobody knows it. */
export type OriginOf = (runId: string) => Promise<string | null>;

/** Surfaces on which no person writes. */
const WITHOUT_PERSON: ReadonlySet<string> = new Set(["eval", "cron"]);
/** A longer chain of runs is no conversation. */
const MAX_PARENTS = 64;

/** Runs that were found to be of a person, so that a long conversation is not walked again for each of its runs. */
export type KnownRuns = Set<string>;

/**
 * True only when the run and everything that it came from is of a person, and so is the session. What is not known is not
 * of a person: then something is not learned, which is the smaller harm.
 */
export async function isWorkOfPerson(
  system: KernelClient,
  runId: string,
  originOf: OriginOf,
  known: KnownRuns = new Set(),
): Promise<boolean> {
  let next: string | undefined = runId;
  const sessions = new Set<string>();
  const seen: string[] = [];
  while (next !== undefined && !known.has(next)) {
    if (seen.length >= MAX_PARENTS || (await originOf(next)) !== "user") return false;
    seen.push(next);
    const run: Run = await system.call("run.get", { run_id: next });
    sessions.add(run.session_id);
    next = run.parent_run_id;
  }
  for (const session_id of sessions) {
    const { surface } = await system.call("ledger.session_get", { session_id });
    if (WITHOUT_PERSON.has(surface)) return false;
  }
  for (const run of seen) known.add(run);
  return true;
}
