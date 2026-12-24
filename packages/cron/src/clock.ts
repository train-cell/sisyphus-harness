/** Time as scheduled jobs see it. It is passed in, so that a test can live through a year in a second. */
export interface Clock {
  /** The time of day. It can jump: people set clocks, and a computer that slept wakes up later. */
  now(): Date;
  /** Milliseconds that only go forward. For lengths of time, not for dates. */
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

/** A clock that stands still until a test moves it. */
export class SimClock implements Clock {
  #now: number;
  #monotonic = 0;

  constructor(start: string) {
    this.#now = Date.parse(start);
  }

  now(): Date {
    return new Date(this.#now);
  }

  monotonicMs(): number {
    return this.#monotonic;
  }

  /** Time passes while the program runs. */
  advance(ms: number): void {
    this.#now += ms;
    this.#monotonic += ms;
  }

  /** The computer sleeps: the date goes on, and the running time of the program does not (as on macOS). */
  sleep(ms: number): void {
    this.#now += ms;
  }

  /** Somebody sets the clock, forward or back. */
  set(at: string): void {
    this.#now = Date.parse(at);
  }
}
