/**
 * Whether the computer slept, or the program was stopped, since the last look (plan §13, "after sleep", "clock change"). The program looks
 * at a fixed interval. A look that comes much later than that interval means that time went by without the program working. Two clocks
 * say it, and they do not agree on every system:
 *
 *  - The running time goes on while the program is stopped (SIGSTOP) on every system. On macOS it also goes on through a sleep; on Linux
 *    it stands still through a sleep. A late look on the running time is therefore a sleep or a stopped program: kind `sleep`.
 *  - The date always goes on, through a sleep and through a clock that somebody set. A late look that the running time does not show is
 *    kind `clock`. On Linux a sleep looks exactly like that, so there it is kind `clock`: both kinds get the same recovery.
 *
 * A clock set back does not hide a sleep that the running time shows (macOS). On Linux a sleep that comes with a clock set back is hidden:
 * the date shows less time than went by and the running time shows none. That is a known limit, not a guess that the code makes.
 *
 * A look that is late only because the program was busy also counts, and it costs one recovery too many. That does no harm: the recovery
 * checks every delivery before it sends again, and it is done once for each look.
 */
import type { Clock } from "@harness/cron";

/** How often the lasting program looks, when nothing is late. */
export const LOOK_EVERY_MS = 1_000;
/** A look this much later than its interval counts as away. Shorter gaps are corrections of the clock, which the time service makes. */
export const LATE_MS = 60_000;

export interface Away {
  /** `none`: the look was on time. `sleep`: the running time shows it. `clock`: only the date shows it. */
  readonly kind: "none" | "sleep" | "clock";
  /** The time that went by since the last look, by the clock that showed it. Zero when nothing is away. */
  readonly ms: number;
}

export interface SleepWatchOptions {
  readonly intervalMs?: number;
  readonly lateMs?: number;
}

export class SleepWatch {
  readonly #clock: Clock;
  readonly #interval: number;
  readonly #late: number;
  #wall: number;
  #running: number;

  constructor(clock: Clock, options: SleepWatchOptions = {}) {
    this.#clock = clock;
    this.#interval = options.intervalMs ?? LOOK_EVERY_MS;
    this.#late = options.lateMs ?? LATE_MS;
    this.#wall = clock.now().getTime();
    this.#running = clock.monotonicMs();
  }

  /** Looks now. Each look starts a new count, so no time is counted twice. */
  look(): Away {
    const wall = this.#clock.now().getTime();
    const running = this.#clock.monotonicMs();
    const wallSpan = wall - this.#wall;
    const runningSpan = running - this.#running;
    this.#wall = wall;
    this.#running = running;
    if (runningSpan - this.#interval >= this.#late) return { kind: "sleep", ms: runningSpan };
    if (wallSpan - this.#interval >= this.#late) return { kind: "clock", ms: wallSpan };
    return { kind: "none", ms: 0 };
  }
}
