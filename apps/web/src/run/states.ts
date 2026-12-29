interface Told {
  readonly run_id: string;
  readonly state: string;
  readonly state_reason?: string | null | undefined;
  /** The kernel says that the program of the run is gone. In the record such a run works for ever. */
  readonly is_lost: boolean;
}

/**
 * The state that a page says. A run without a program does nothing any more. Of one that reconciles something else counts more: nobody knows what
 * became of a change, and the program that saw it has said so and left. One that did nothing because nobody answered it is no success, although
 * nothing has failed in it.
 */
export const nowOf = (run: Pick<Told, "state" | "state_reason" | "is_lost">): string => {
  const { state, is_lost } = run;
  if (is_lost && state !== "reconciling") return "gone";
  return isUndone(run) ? UNDONE : state;
};

/** The state that a page says of a run which has left its work undone (`isUndone`). */
export const UNDONE = "undone";

/** Why a run is in its state, in the word of the record. Null when nobody knows it, or when the state says it already. */
export const reasonOf = (run: Pick<Told, "state" | "state_reason" | "is_lost">): string | null =>
  ["gone", UNDONE].includes(nowOf(run)) ? null : (run.state_reason ?? null);

/** The ID of a run that somebody has to go on with before it does anything, because its program is gone. Null for every other one. */
export const goneRunOf = ({ run, is_lost }: Pick<RunView, "run" | "is_lost">): string | null =>
  nowOf({ state: run.state, is_lost }) === "gone" ? run.run_id : null;

/** A run that has asked the person waits, whatever it was doing. */
export const stateOf = (run: Told, asking: ReadonlySet<string>): string =>
  asking.has(run.run_id) ? "waiting_approval" : nowOf(run);

/** The sign and the color of each state of a run. The words beside them are in `words.states`. */
import type { RunView } from "@harness/bff/wire";
import { isUndone } from "@harness/cli/undone";
import type { Sign } from "../ui/icons.tsx";
import type { Tone } from "../ui/parts.tsx";

export const STATES: Readonly<Record<string, readonly [Sign, Tone]>> = {
  succeeded: ["check", "good"],
  undone: ["ask", "warn"],
  failed: ["cross", "bad"],
  cancelled: ["stop", "warn"],
  budget_exhausted: ["clock", "warn"],
  waiting_approval: ["ask", "warn"],
  waiting_input: ["ask", "warn"],
  paused: ["pause", "warn"],
  reconciling: ["warn", "warn"],
  gone: ["warn", "warn"],
};
