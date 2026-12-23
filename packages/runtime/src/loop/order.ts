/**
 * The order of the calls of one answer (plan 7.1 step 4, H4 step 4): calls that only read run side by side, and every
 * change has its own place. A read sees all changes that the model wrote before it, and a change waits for everything
 * before it.
 */
export class CallOrder {
  readonly #changes: readonly boolean[];
  readonly #finished: Promise<void>[];
  readonly #finish: (() => void)[] = [];
  readonly #waiting: (() => void)[] = [];
  #free: number;

  constructor(changes: readonly boolean[], width: number) {
    this.#changes = changes;
    this.#free = Math.max(1, width);
    this.#finished = changes.map(
      () =>
        new Promise<void>((done) => {
          this.#finish.push(done);
        }),
    );
  }

  /** Runs one call when it is its turn. Every call must be passed here once, or later ones wait forever. */
  async run<T>(index: number, act: () => Promise<T>): Promise<T> {
    try {
      const change = this.#changes[index] ?? true;
      await Promise.all(
        this.#finished.slice(0, index).filter((_, before) => change || this.#changes[before]),
      );
      await this.#enter();
      try {
        return await act();
      } finally {
        this.#leave();
      }
    } finally {
      this.#finish[index]?.();
    }
  }

  async #enter(): Promise<void> {
    if (this.#free > 0) {
      this.#free -= 1;
      return;
    }
    await new Promise<void>((next) => {
      this.#waiting.push(next);
    });
  }

  #leave(): void {
    const next = this.#waiting.shift();
    // The place goes straight to the next one that waits, so nobody can take it in between.
    if (next === undefined) this.#free += 1;
    else next();
  }
}
