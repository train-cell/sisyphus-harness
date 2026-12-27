/** Time as scheduled jobs see it. It is passed in, so that a test can live through a year in a second. */
export interface Clock {
  /** The time of day. It can jump: people set clocks, and a computer that slept wakes up later. */
  now(): Date;
  /**
   * Milliseconds that only go forward, for lengths of time, not for dates. Whether they go on while the computer sleeps depends on the
   * system: Node.js on macOS counts through a sleep (it reads the continuous clock), on Linux the monotonic clock stands still. A program
   * that needs both kinds reads both, and `SleepWatch` is the one place that does (packages/gateways/src/away/sleep.ts).
   */
  monotonicMs(): number;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  monotonicMs(): number {
    return performance.now();
  }
}

export interface SimClockOptions {
  /**
   * As on macOS: the running time goes on through a sleep. The default is as on Linux: it stands still. Tests that need both kinds ask for
   * it by name, so that neither kind is taken for granted.
   */
  readonly runningThroughSleep?: boolean;
}

/** A clock that stands still until a test moves it. */
export class SimClock implements Clock {
  readonly #runningThroughSleep: boolean;
  #now: number;
  #monotonic = 0;

  constructor(start: string, options: SimClockOptions = {}) {
    this.#now = Date.parse(start);
    this.#runningThroughSleep = options.runningThroughSleep ?? false;
  }

  now(): Date {
    return new Date(this.#now);
  }

  monotonicMs(): number {
    return this.#monotonic;
  }

  /** Time passes while the program runs: both the date and the running time go on. */
  advance(ms: number): void {
    this.#now += ms;
    this.#monotonic += ms;
  }

  /** The computer sleeps: the date goes on. The running time goes on only when this clock was made so. */
  sleep(ms: number): void {
    this.#now += ms;
    if (this.#runningThroughSleep) this.#monotonic += ms;
  }

  /** Somebody sets the clock, forward or back. The running time does not change. */
  set(at: string): void {
    this.#now = Date.parse(at);
  }
}
