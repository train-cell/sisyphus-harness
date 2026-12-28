interface Told {
  readonly run_id: string;
  readonly state: string;
  /** The kernel says that the program of the run is gone. In the record such a run works for ever. */
  readonly is_lost: boolean;
}

/**
 * The state that a page says. A run without a program does nothing any more. Of one that reconciles something else counts more: nobody knows what
 * became of a change, and the program that saw it has said so and left.
 */
export const nowOf = ({ state, is_lost }: Pick<Told, "state" | "is_lost">): string =>
  is_lost && state !== "reconciling" ? "gone" : state;

/** The ID of a run that somebody has to go on with before it does anything, because its program is gone. Null for every other one. */
export const goneRunOf = ({ run, is_lost }: Pick<RunView, "run" | "is_lost">): string | null =>
  nowOf({ state: run.state, is_lost }) === "gone" ? run.run_id : null;

/** A run that has asked the person waits, whatever it was doing. */
export const stateOf = (run: Told, asking: ReadonlySet<string>): string =>
  asking.has(run.run_id) ? "waiting_approval" : nowOf(run);

/** The sign and the color of each state of a run. The words beside them are in `words.states`. */
import type { RunView } from "@harness/bff/wire";
import type { Sign } from "../ui/icons.tsx";
import type { Tone } from "../ui/parts.tsx";

export const STATES: Readonly<Record<string, readonly [Sign, Tone]>> = {
  succeeded: ["check", "good"],
  failed: ["cross", "bad"],
  cancelled: ["stop", "warn"],
  budget_exhausted: ["clock", "warn"],
  waiting_approval: ["ask", "warn"],
  waiting_input: ["ask", "warn"],
  paused: ["pause", "warn"],
  reconciling: ["warn", "warn"],
  gone: ["warn", "warn"],
};
