/**
 * The wish of a person to have the conversation of a session made shorter (plan Appendix C, `compact`). It waits in the ledger, so it
 * outlives the page, the worker and the kernel. The run that works takes it before its next request; without one the next run does. It is
 * no message: the model never reads it, and it does not begin a task.
 */
import type { Kernel } from "./messages.ts";

/** Nobody asks more often before a request goes out. What is left is taken before the next one. */
const MOST = 100;

/** The most letters of what a person asks the summary to keep (`/compact WORDS`). Longer words are refused where they are typed. */
export const MOST_WISH_LETTERS = 1_000;

export class ShortenWishes {
  readonly #kernel: Kernel;
  readonly #sessionId: string;

  /** `kernel` is a connection of the system. */
  constructor(kernel: Kernel, sessionId: string) {
    this.#kernel = kernel;
    this.#sessionId = sessionId;
  }

  /**
   * The same key again is the same wish, also after it came true. `words` are what the person wants kept, in their own words; the
   * summary gets them as their wish, and they are cut to `MOST_WISH_LETTERS` letters.
   */
  async ask(key: string, words = ""): Promise<void> {
    const kept = [...words.trim()].slice(0, MOST_WISH_LETTERS).join("");
    await this.#kernel.call("ledger.outbox_enqueue", {
      target: this.#target,
      key: `${this.#target}/${key}`,
      payload: kept === "" ? {} : { words: kept },
      next_retry_utc: new Date().toISOString(),
    });
  }

  async waiting(): Promise<readonly string[]> {
    return (await this.#pending()).map(({ outbox_id }) => outbox_id);
  }

  /** What waits for the next compaction: the wishes, and the words that came with them, joined by lines, cut to the most letters. */
  async wanted(): Promise<{ readonly ids: readonly string[]; readonly words: string }> {
    const rows = await this.#pending();
    const said = rows.flatMap(({ payload }) => {
      const words = (payload as { words?: unknown } | null)?.words;
      return typeof words === "string" && words !== "" ? [words] : [];
    });
    return {
      ids: rows.map(({ outbox_id }) => outbox_id),
      words: [...said.join("\n")].slice(0, MOST_WISH_LETTERS).join(""),
    };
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

  async #pending(): Promise<readonly { outbox_id: string; payload: unknown }[]> {
    const wish = { target: this.#target, limit: MOST };
    return await this.#kernel.call("ledger.outbox_pending", wish);
  }

  get #target(): string {
    return `shorten/${this.#sessionId}`;
  }
}
