/** The list of steps that a model keeps of its task (`tools.steps`), as every surface reads it out of the record of a run (plan §7.2, H13). */
import { MOST_STEPS, STEP_STATES, type StepOfRun, type StepState } from "@harness/tools";
import { oneLine } from "@harness/tools/text";

/** The name of the event under which the whole list stands in the record. The newest one counts. */
export const STEPS = "steps";

const SIGNS: Readonly<Record<StepState, string>> = {
  open: "·",
  now: "→",
  done: "✓",
  dropped: "–",
};

/** What stands in the record of a run, which another program may have written. Null when it is no list. */
export function stepsIn(payload: object): readonly StepOfRun[] | null {
  const { phase, steps } = payload as { readonly phase?: unknown; readonly steps?: unknown };
  if (phase !== STEPS || !Array.isArray(steps)) return null;
  return steps.slice(0, MOST_STEPS).flatMap((one: Partial<Record<keyof StepOfRun, unknown>>) => {
    if (typeof one !== "object" || one === null) return [];
    const text = typeof one.text === "string" ? oneLine(one.text, 200).trim() : "";
    const state = STEP_STATES.find((name) => name === one.state);
    return text === "" || state === undefined ? [] : [{ text, state }];
  });
}

export const stepLine = ({ text, state }: StepOfRun): string => `${SIGNS[state]} ${text}`;

/** The steps that are new, or stand in another way than before. The model sends the whole list each time, and nobody wants to read it each time. */
export function changedSteps(
  before: readonly StepOfRun[],
  now: readonly StepOfRun[],
): readonly StepOfRun[] {
  const stood = new Map(before.map(({ text, state }) => [text, state]));
  return now.filter(({ text, state }) => stood.get(text) !== state);
}

export const stepsHead = (steps: readonly StepOfRun[]): string =>
  `Steps · ${steps.filter(({ state }) => state === "done").length} of ${steps.length} done`;
