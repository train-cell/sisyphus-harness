/**
 * What the harness does of its own when a task is over: it looks whether the person has corrected it, and tries the lesson (plan §9.2). The
 * person does not wait for it. The next task, Esc or the end of the screen ends it at once, and one piece of work comes after the other.
 */
import type { Afterwards } from "../work/attend.ts";

export class Aftermath {
  readonly #waiting: Afterwards[] = [];
  readonly #onError: (error: unknown) => void;
  #now: { readonly stop: AbortController; readonly over: Promise<void> } | null = null;

  constructor(onError: (error: unknown) => void) {
    this.#onError = onError;
  }

  get isAtWork(): boolean {
    return this.#now !== null && !this.#now.stop.signal.aborted;
  }

  add(work: Afterwards): void {
    this.#waiting.push(work);
  }

  /** Begins what waits. It is asked for only while no task works. */
  begin(): void {
    if (this.#now !== null) return;
    const work = this.#waiting.shift();
    if (work === undefined) return;
    const stop = new AbortController();
    const over = work(stop.signal)
      .catch(this.#onError)
      .finally(() => {
        this.#now = null;
        if (!stop.signal.aborted) this.begin();
      });
    this.#now = { stop, over };
  }

  /** Until nothing is at work and nothing waits. */
  async idle(): Promise<void> {
    while (this.#now !== null) await this.#now.over;
  }

  /** Ends what is at work now. It takes a moment until its copy of the project is gone, and nobody has to wait for that. */
  stop(): void {
    this.#now?.stop.abort();
  }

  /** Nothing begins any more, and what was at work has cleaned up. */
  async close(): Promise<void> {
    this.#waiting.length = 0;
    this.stop();
    await this.#now?.over;
  }
}
