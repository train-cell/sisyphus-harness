/**
 * A sleep of the computer, seen from the clock (plan §13, away mode and waking up). The date goes on while the computer sleeps and the
 * running time does not, so the two parts. A small correction of the clock is no sleep.
 */
import type { Clock } from "@harness/cron";

/** Shorter gaps are corrections of the clock, which the time service makes now and then. */
export const SLEEP_AT_LEAST_MS = 60_000;

export class SleepWatch {
  readonly #clock: Clock;
  #wall: number;
  #running: number;

  constructor(clock: Clock) {
    this.#clock = clock;
    this.#wall = clock.now().getTime();
    this.#running = clock.monotonicMs();
  }

  /** The length of the sleep since the last look, or 0. Every look starts a new count, so no time is counted twice. */
  look(): number {
    const wall = this.#clock.now().getTime();
    const running = this.#clock.monotonicMs();
    const gap = wall - this.#wall - (running - this.#running);
    this.#wall = wall;
    this.#running = running;
    return gap >= SLEEP_AT_LEAST_MS ? gap : 0;
  }
}
