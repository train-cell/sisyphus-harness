/**
 * Answers and calls that were refused, one after the other (plan 7.1 step 3 and 7, H4). The same defect three times ends the run, and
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

/** What a call gets that a rule forbids, or that somebody has to allow where nobody is. A mistake of the call itself has another code. */
const NOT_ALLOWED: ReadonlySet<string> = new Set([
  "ERR_APPROVAL_DENIED",
  "ERR_APPROVAL_REQUIRED",
  "ERR_DENIED",
  "ERR_HOOK_DENIED",
  "ERR_NOBODY_TO_ASK",
  "ERR_PATH_OUTSIDE",
  "ERR_RING0",
]);

/**
 * Calls that were not allowed, with nothing else in between. A model that has no other idea asks for one thing after the other, each a little
 * different, so no failure is the same as the one before. Where nobody can say yes, that uses up the limits of the run for nothing.
 */
export class RefusedCalls {
  readonly #most: number | null;
  #inARow = 0;
  /** The turn of the first one of them. */
  #since = 0;

  constructor(most: number | null) {
    this.#most = most;
  }

  /**
   * The code of a result, or null when the call has worked. True: so many are enough. One answer can have more calls than that, and whoever
   * made it has not heard of any refusal yet: only calls of a later answer end the run.
   */
  count(code: string | null, turn: number): boolean {
    if (code === null || !NOT_ALLOWED.has(code)) this.#inARow = 0;
    else {
      if (this.#inARow === 0) this.#since = turn;
      this.#inARow += 1;
    }
    return this.#most !== null && this.#inARow >= this.#most && turn > this.#since;
  }
}
