/**
 * `steps`: the model keeps the list of what it still has to do in a longer task. The list stands in the record of the run, so the person sees how
 * far the work is, and the model finds it again when its window was made shorter or somebody went on with the run. It is words and gives no right.
 */
import { ToolError } from "../errors.ts";
import { withoutRights } from "../run/pipeline.ts";
import { visible } from "../text.ts";
import type { Tool } from "../tool.ts";
import { HARNESS } from "./memory.ts";

/** Whoever has more of them has a plan and no list. */
export const MOST_STEPS = 20;
const MOST_LETTERS = 200;
export const STEP_STATES = ["open", "now", "done", "dropped"] as const;
export type StepState = (typeof STEP_STATES)[number];

export interface StepOfRun {
  readonly text: string;
  readonly state: StepState;
}

export interface StepsDesk {
  /** The list as it stands in the record. Empty when there is none. */
  read(): Promise<readonly StepOfRun[]>;
  write(steps: readonly StepOfRun[]): Promise<void>;
}

const SIGNS: Readonly<Record<StepState, string>> = {
  open: "[ ]",
  now: "[>]",
  done: "[x]",
  dropped: "[-]",
};

const wrong = (text: string) => new ToolError("ERR_TOOL_ARGUMENTS", `steps: ${text}`, "none");

function listIn(given: unknown): readonly StepOfRun[] | null {
  if (!Array.isArray(given)) return null;
  const steps = given.map((one: { readonly text?: unknown; readonly state?: unknown }) => ({
    // One line: a line break in a step would look like one more step.
    text: visible(String(one.text)).replace(/\s+/gu, " ").trim(),
    state: (one.state ?? "open") as StepState,
  }));
  if (steps.some(({ text }) => text === "")) throw wrong("a step has no words");
  if (new Set(steps.map(({ text }) => text)).size < steps.length)
    throw wrong("the same step twice");
  return steps;
}

const listText = (steps: readonly StepOfRun[]): string =>
  steps.map(({ text, state }) => `${SIGNS[state]} ${text}`).join("\n");

export function stepsTool(desk: StepsDesk): Tool {
  return withoutRights({
    name: "steps",
    source: HARNESS,
    toolClass: "session",
    changes: false,
    line: "Keeps the list of the steps of this task with their state (steps, to-do list, βήματα, λίστα)",
    description: `Keeps the list of the steps of this task, which the user sees too. Use it when a task has three steps or more that depend on each other. Give the whole list each time, at most ${MOST_STEPS} steps in few words. States: open, now (what you work on, one at a time), done (only when you have checked it), dropped. Without steps it gives you the list as it stands. It is no answer to the user and no proof.`,
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          maxItems: MOST_STEPS,
          items: {
            type: "object",
            properties: {
              text: { type: "string", minLength: 1, maxLength: MOST_LETTERS },
              state: { type: "string", enum: [...STEP_STATES] },
            },
            required: ["text", "state"],
            additionalProperties: false,
          },
        },
      },
      required: [],
      additionalProperties: false,
    },
    limits: { timeoutMs: 60_000 },
    asks: async () => [],
    async prepare(values) {
      const steps = listIn(values.steps);
      if (steps === null)
        return {
          summary: "read the list of steps",
          effects: [],
          async run() {
            const now = await desk.read();
            const text = now.length === 0 ? "There is no list of steps yet." : listText(now);
            return { ok: true, text, value: { steps: now.map((one) => ({ ...one })) } };
          },
        };
      const done = steps.filter(({ state }) => state === "done").length;
      return {
        summary: `keep the list of steps: ${done} of ${steps.length} done`,
        effects: [],
        async run() {
          await desk.write(steps);
          const next = steps.find(({ state }) => state === "now" || state === "open");
          const text =
            next === undefined
              ? "Kept. No step is open any more: check the whole, and give your answer."
              : `Kept: ${done} of ${steps.length} done.`;
          return { ok: true, text, value: { done, all: steps.length } };
        },
      };
    },
  });
}
