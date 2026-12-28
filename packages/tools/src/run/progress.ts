/**
 * How far a long call is, as whoever does it tells (plan H13, "what it does now"). It stands in the record for the person who looks on. The model
 * reads none of it: the words can be of a server, and the answer of the call says how it ended.
 */
import type { Clock } from "@harness/runtime";
import type { RunRecord } from "./inside.ts";

export interface Progress {
  readonly done: number;
  /** What `done` ends at. Absent: nobody has said it. */
  readonly of?: number;
  readonly text?: string;
}

/** The phase of its events. */
export const CALL_PROGRESS = "call_progress";

/** A call that ends before says nothing. */
const FIRST_MS = 2_000;
/** Between two words at least this part of the time that it has taken so far, so that an hour leaves less than a hundred of them. */
const RARER = 0.1;

/** Lets the newest word through, and that rarely. What comes too early is kept, so the last word before a silence is told too. */
export class Pace {
  readonly #clock: Clock;
  readonly #tell: (now: Progress) => unknown;
  readonly #begun: number;
  #next: number;
  #newest: Progress | null = null;
  #last = "";
  #stopTimer: (() => void) | null = null;
  #telling: unknown = null;
  #isOver = false;

  constructor(clock: Clock, tell: (now: Progress) => unknown) {
    this.#clock = clock;
    this.#tell = tell;
    this.#begun = clock.now();
    this.#next = this.#begun + FIRST_MS;
  }

  hear(now: Progress): void {
    if (this.#isOver) return;
    this.#newest = now;
    if (this.#stopTimer !== null) return;
    const wait = this.#next - this.#clock.now();
    if (wait <= 0) this.#goes();
    else this.#stopTimer = this.#clock.after(wait, () => this.#goes());
  }

  /** Nothing comes after it, and what was on its way has arrived. */
  async end(): Promise<void> {
    this.#isOver = true;
    this.#stopTimer?.();
    this.#stopTimer = null;
    await this.#telling;
  }

  #goes(): void {
    this.#stopTimer = null;
    const word = JSON.stringify(this.#newest);
    if (this.#newest === null || word === this.#last) return;
    this.#last = word;
    const now = this.#clock.now();
    this.#next = now + Math.max(FIRST_MS, (now - this.#begun) * RARER);
    this.#telling = this.#tell(this.#newest);
  }
}

/** Which call it is, as its other events name it. */
export type WhichCall =
  | { readonly turn: number; readonly call: string }
  | { readonly turn: number; readonly parent: string; readonly inside: number };

export const progressIn =
  (record: Pick<RunRecord, "append">, which: WhichCall, tool: string) =>
  async (now: Progress): Promise<void> => {
    try {
      const payload = { phase: CALL_PROGRESS, ...which, tool, ...now };
      await record.append({ type: "status", payload });
    } catch {
      // intentionally ignored: a record that takes nothing any more ends the run at its next event, and no call ends for a word about it
    }
  };
