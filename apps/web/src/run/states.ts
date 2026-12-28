interface Told {
  readonly run_id: string;
  readonly state: string;
  /** The kernel says that the program of the run is gone. In the record such a run works for ever. */
  readonly is_lost: boolean;
}

/** A run that has asked the person waits, whatever it was doing. One without a program does nothing any more. */
export const stateOf = ({ run_id, state, is_lost }: Told, asking: ReadonlySet<string>): string =>
  asking.has(run_id) ? "waiting_approval" : is_lost ? "gone" : state;

/** The sign and the color of each state of a run. The words beside them are in `words.states`. */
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
