/** How many streams are open. The kernel serves 256 connections in all, or 64 where the user may have few open files, and the terminals of the person need some of them too. */
import { ApiError } from "../errors.ts";
import { LIMITS } from "../limits.ts";
import type { Session } from "../sessions.ts";

/** The streams that the kernel can serve in all, besides the terminals of the person. */
const MOST = 32;

export class Places {
  readonly #open = new Map<string, number>();

  get count(): number {
    return [...this.#open.values()].reduce((sum, one) => sum + one, 0);
  }

  /** Takes a place and returns the function that gives it back. */
  take(session: Session): () => void {
    const { id } = session;
    const own = this.#open.get(id) ?? 0;
    // All windows of one browser are one session, and each window follows its run. A device has fewer places (`limits.ts`).
    if (own >= LIMITS[session.kind].streams || this.count >= MOST)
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
