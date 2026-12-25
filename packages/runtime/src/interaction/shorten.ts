/**
 * The wish of a person to have the conversation of a session made shorter (plan Appendix C, `compact`). It waits in the ledger, so it
 * outlives the page, the worker and the kernel. The run that works takes it before its next request; without one the next run does. It is
 * no message: the model never reads it, and it does not begin a task.
 */
import type { Kernel } from "./messages.ts";

/** Nobody asks more often before a request goes out. What is left is taken before the next one. */
const MOST = 100;

export class ShortenWishes {
  readonly #kernel: Kernel;
  readonly #sessionId: string;

  /** `kernel` is a connection of the system. */
  constructor(kernel: Kernel, sessionId: string) {
    this.#kernel = kernel;
    this.#sessionId = sessionId;
  }

  /** The same key again is the same wish, also after it came true. */
  async ask(key: string): Promise<void> {
    await this.#kernel.call("ledger.outbox_enqueue", {
      target: this.#target,
      key: `${this.#target}/${key}`,
      payload: {},
      next_retry_utc: new Date().toISOString(),
    });
  }

  async waiting(): Promise<readonly string[]> {
    const wish = { target: this.#target, limit: MOST };
    const rows = await this.#kernel.call("ledger.outbox_pending", wish);
    return rows.map(({ outbox_id }) => outbox_id);
  }

  /** They have come true, or could not. One compaction answers all that waited for it. */
  async done(wishes: readonly string[]): Promise<void> {
    for (const outbox_id of wishes) {
      try {
        await this.#kernel.call("ledger.outbox_ack", { outbox_id });
      } catch (error) {
        // intentionally ignored: another run of the session has taken the same wish, which is no harm
        if ((error as { code?: unknown }).code !== "ERR_INVALID_TRANSITION") throw error;
      }
    }
  }

  get #target(): string {
    return `shorten/${this.#sessionId}`;
  }
}
