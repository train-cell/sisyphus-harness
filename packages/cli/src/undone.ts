/** A run that has ended without a fault and without doing what it was there for. The terminal and the page load this, so it needs nothing else. */
import { ANSWER_MISSING } from "@harness/runtime/ends";

interface Ended {
  readonly state: string;
  readonly state_reason?: string | null | undefined;
}

/** Nobody answered its question, and nothing was changed. The kernel keeps `succeeded`, because no check has failed. */
export const isUndone = ({ state, state_reason }: Ended): boolean =>
  state === "succeeded" && state_reason === ANSWER_MISSING;

/** What a person calls done. */
export const isDone = (run: Ended): boolean => run.state === "succeeded" && !isUndone(run);
