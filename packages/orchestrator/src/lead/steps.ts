/**
 * Runs that are no part of the work: a plan, a split, a review, a step of a script. Each one has a key. Its result is on the board, so
 * whoever goes on with the task after a crash asks no model for the same thing again.
 */

import { TaskOver } from "@harness/runtime";
import type { Board } from "../board/board.ts";
import type { StepResult } from "../board/state.ts";
import type { Errand, Hands, Listening } from "../crew/hands.ts";
import { endInLine } from "../text.ts";

/** Plans are long, and the next run reads all of them. */
const MOST_LETTERS = 60_000;

export type Step = Omit<Errand, "run_id">;

export interface StepsOptions {
  readonly board: Board;
  readonly hands: Hands;
  readonly signal: AbortSignal;
}

export class Steps {
  readonly #options: StepsOptions;

  constructor(options: StepsOptions) {
    this.#options = options;
  }

  /** `make` is asked only when the step has no result yet. */
  async run(key: string, make: () => Step | Promise<Step>): Promise<StepResult> {
    const { board, hands, signal } = this.#options;
    const known = board.state.steps.get(key);
    if (known !== undefined && known.result !== null) return known.result;
    const step = await make();
    const listening: Listening = { began: async () => undefined, answered: () => undefined };
    const left =
      known === undefined || known.run_id === null
        ? null
        : await hands.goOn({ ...step, run_id: known.run_id }, listening, signal);
    if (left !== null && left.outcome !== "stopped") return this.#end(key, left);
    const run_id = hands.newRunId();
    await board.write({ change: "step", key, run_id });
    return this.#end(key, await hands.work({ ...step, run_id }, listening, signal));
  }

  /** A step that asks no model. Its result is kept like that of the others. */
  async take(key: string, work: () => Promise<StepResult>): Promise<StepResult> {
    const { board } = this.#options;
    const known = board.state.steps.get(key)?.result ?? null;
    if (known !== null) return known;
    const result = await work();
    await board.write({ change: "step_end", key, result });
    return result;
  }

  async #end(key: string, ended: Awaited<ReturnType<Hands["work"]>>): Promise<StepResult> {
    const { outcome, why, answer, session_id, over } = ended;
    if (over !== undefined) throw over;
    if (outcome === "uncertain") throw new TaskOver("failed", "effect_unknown");
    const isDone = outcome === "done";
    const text = isDone ? answer : (why ?? "it has not done its work");
    const result = {
      ok: isDone,
      text: endInLine(text, MOST_LETTERS, [key, session_id]),
      session_id,
    };
    await this.#options.board.write({ change: "step_end", key, result });
    return result;
  }
}
