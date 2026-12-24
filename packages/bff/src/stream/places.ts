/** How many streams are open. The kernel serves 64 connections in all, and the terminals of the person need some of them too. */
import { ApiError } from "../errors.ts";
import type { Session } from "../sessions.ts";

/** All windows of one browser are one session, and each window follows its run. */
const MOST_OF_ONE = 16;
const MOST = 32;

export class Places {
  readonly #open = new Map<string, number>();

  get count(): number {
    return [...this.#open.values()].reduce((sum, one) => sum + one, 0);
  }

  /** Takes a place and returns the function that gives it back. */
  take({ id }: Session): () => void {
    const own = this.#open.get(id) ?? 0;
    if (own >= MOST_OF_ONE || this.count >= MOST)
      throw new ApiError(
        429,
        "ERR_TOO_MANY_STREAMS",
        "too many streams are open. Close one of them",
        "safe",
      );
    this.#open.set(id, own + 1);
    let isOpen = true;
    return () => {
      if (!isOpen) return;
      isOpen = false;
      const left = (this.#open.get(id) ?? 1) - 1;
      if (left > 0) this.#open.set(id, left);
      else this.#open.delete(id);
    };
  }
}
