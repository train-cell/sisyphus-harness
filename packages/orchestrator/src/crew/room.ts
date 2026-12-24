/** How many requests a model gets at once (plan §8.3: workers share one provider). Whoever comes first is asked first. */
import type { Line } from "@harness/runtime";

export type Leave = () => void;

export class Room implements Line {
  readonly #most: number;
  readonly #line: (() => void)[] = [];
  #inside = 0;

  constructor(most: number) {
    if (!Number.isInteger(most) || most < 1) throw new RangeError(`no room for ${most} requests`);
    this.#most = most;
  }

  /** Waits for a place. Rejects with the reason of the signal, and then no place is taken. */
  enter(signal: AbortSignal): Promise<Leave> {
    return new Promise((done, fail) => {
      if (signal.aborted) {
        fail(signal.reason);
        return;
      }
      const go = () => {
        signal.removeEventListener("abort", gone);
        this.#inside += 1;
        done(this.#leave());
      };
      const gone = () => {
        this.#line.splice(this.#line.indexOf(go), 1);
        fail(signal.reason);
      };
      if (this.#inside < this.#most) go();
      else {
        this.#line.push(go);
        signal.addEventListener("abort", gone, { once: true });
      }
    });
  }

  /** A place is given back once, however often somebody says so. */
  #leave(): Leave {
    let isOut = false;
    return () => {
      if (isOut) return;
      isOut = true;
      this.#inside -= 1;
      this.#line.shift()?.();
    };
  }
}
