/**
 * Answers that were refused, one after the other (plan 7.1 step 3 and 7, H4). The same defect three times ends the run, and
 * so do too many defects in a row, each of another kind. A worker that goes on with a run counts what the record says.
 */
import { DO_SOMETHING_ELSE, MAX_IDENTICAL_FAILURES, type Repeats } from "./repeats.ts";

export interface CountedAnswer {
  readonly turn: number;
  /** Null when the answer was good. */
  readonly refused: string | null;
  /** The defects of its calls are counted with the calls. */
  readonly hasCalls: boolean;
}

export interface Counted {
  /** The reason to end the run, or null. */
  readonly ends: "answers_refused" | "repeated_failure" | null;
  /** What the model hears besides the defect itself, or an empty text. */
  readonly advice: string;
}

export class RefusedAnswers {
  readonly #repeats: Repeats;
  readonly #most: number;
  #inARow = 0;

  constructor(repeats: Repeats, most: number) {
    this.#repeats = repeats;
    this.#most = most;
  }

  count({ turn, refused, hasCalls }: CountedAnswer): Counted {
    if (refused === null) {
      this.#inARow = 0;
      this.#repeats.worked("answer");
      return { ends: null, advice: "" };
    }
    this.#inARow += 1;
    const ends = this.#inARow >= this.#most ? "answers_refused" : null;
    if (hasCalls) return { ends, advice: "" };
    const times = this.#repeats.failed("answer", `answer:${refused}`, turn);
    return {
      ends: ends ?? (times >= MAX_IDENTICAL_FAILURES ? "repeated_failure" : null),
      advice: times > 1 ? `\n${DO_SOMETHING_ELSE}` : "",
    };
  }
}
