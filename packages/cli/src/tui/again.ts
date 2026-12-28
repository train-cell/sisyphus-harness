/**
 * `/again EVERY WORDS`: the same words again after each pause, while the person looks on (extras §4). The pause is armed only when a
 * task has ended, and it is cancelled when the person sends a goal of their own, which then restarts it.
 */
import { UsageError } from "../errors.ts";

/** The smallest pause. A shorter one would run the same task again before anybody has looked at the last one. */
export const SMALLEST_EVERY_MS = 60_000;
/** The longest. A timer that is set for more than 24 days ends at once, and what is to come so rarely is a job. */
const LONGEST_EVERY_MS = 24 * 3_600_000;
/** Runs in a row that fail end it: the model is down, and the next run would fail the same way. */
export const MOST_FAILURES = 3;

const UNIT = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

/** The pauses of the desk. The clock is the real one on the screen; a test moves the time by firing a pause. */
export interface Pauses {
  /** Resolves when the pause ends, or when the signal is aborted. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

export const clockPauses: Pauses = {
  wait: (ms, signal) =>
    new Promise((done) => {
      const timer = setTimeout(done, ms);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          done();
        },
        { once: true },
      );
    }),
};

/** A pause as the person would say it: 2 h, 1 min, 30 s. */
export function pauseText(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  return `${ms / 1_000} s`;
}

export interface AgainWish {
  readonly every: number;
  readonly words: string;
}

/** `off` ends it. Otherwise a pause such as `1m`, a space, and the words. */
export function againIn(text: string): AgainWish | "off" {
  const said = text.trim();
  if (said === "off") return "off";
  const match = /^(\d+)([smh])\s+(.+)$/su.exec(said);
  if (match === null)
    throw new UsageError("/again takes a pause and words, as in /again 1m WORDS, or /again off");
  const [, count = "0", unit = "m", words = ""] = match;
  const every = Number(count) * UNIT[unit as keyof typeof UNIT];
  if (every < SMALLEST_EVERY_MS) throw new UsageError("the smallest pause is 1 minute");
  if (every > LONGEST_EVERY_MS)
    throw new UsageError("the longest pause is 24 hours. For a longer one there is cron");
  return { every, words: words.trim() };
}

/** One `/again` that is on: its pause, and how many runs in a row have failed. */
export class Again {
  readonly every: number;
  readonly words: string;
  readonly #pauses: Pauses;
  readonly #onFire: () => void;
  readonly #clock: () => number;
  #failures = 0;
  /** When the pause that waits is over. */
  #nextAt: number | null = null;
  #armed: AbortController | null = null;

  constructor(wish: AgainWish, pauses: Pauses, clock: () => number, onFire: () => void) {
    this.#clock = clock;
    this.every = wish.every;
    this.words = wish.words;
    this.#pauses = pauses;
    this.#onFire = onFire;
  }

  /** So long until the next one begins. Null while a task works. */
  get leftMs(): number | null {
    return this.#nextAt === null ? null : Math.max(0, this.#nextAt - this.#clock());
  }

  /** The pause starts now. Nothing waits twice: an armed pause is replaced. */
  arm(): void {
    this.disarm();
    const pause = new AbortController();
    this.#armed = pause;
    this.#nextAt = this.#clock() + this.every;
    void this.#pauses.wait(this.every, pause.signal).then(() => {
      if (this.#armed !== pause) return;
      this.#armed = null;
      this.#nextAt = null;
      this.#onFire();
    });
  }

  /** Cancels the pause that waits, if any. A pause that was cancelled never fires. */
  disarm(): void {
    const armed = this.#armed;
    this.#armed = null;
    this.#nextAt = null;
    armed?.abort();
  }

  /** A run of these words has ended. True when the runs in a row that failed have reached the most, so `/again` ends. */
  ran(isDone: boolean): boolean {
    this.#failures = isDone ? 0 : this.#failures + 1;
    return this.#failures >= MOST_FAILURES;
  }
}
