/** One run in a list of runs. */
import type { RunList } from "@harness/bff/wire";
import { useAsking } from "../../api/approvals.ts";
import { STATES, stateOf } from "../../run/states.ts";
import { State } from "../../ui/parts.tsx";
import { useWords } from "../../words/index.ts";

export type Listed = RunList["runs"][number];

/**
 * The newest runs that the person has asked for. The exercises of a measurement and the tries of a lesson are no work of theirs, and
 * `history` in the terminal does not list them either.
 */
export const OWN_RUNS = "/runs?limit=100&origin_id=user";

/** Work of the person that goes on by itself is theirs too: a job. */
export const isOfPerson = ({ origin_id }: Listed): boolean =>
  origin_id === "user" || origin_id === "cron_run";

/** A helper belongs to the run that has asked for it, and is shown there. */
export const isOwn = (run: Listed): boolean => run.parent_run_id === null;
export const ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);

export function RunState({ run }: { run: Listed }) {
  const words = useWords();
  const state = stateOf(run, useAsking());
  const [sign, tone] = STATES[state] ?? (["dot", "quiet"] as const);
  const isAtWork = state === "running" || state === "verifying";
  return (
    <State sign={sign} tone={isAtWork ? "warn" : tone} isAtWork={isAtWork}>
      {words.states[state] ?? state}
    </State>
  );
}
