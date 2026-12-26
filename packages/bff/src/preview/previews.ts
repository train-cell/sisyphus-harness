/**
 * Previews that wait for their frame. The page sends the text and gets an address, the frame opens it once, and then nothing of it is kept.
 * The address cannot be guessed, and only a browser with the cookie of the same session gets the answer.
 */
import { randomBytes } from "node:crypto";
import { ApiError } from "../errors.ts";
import type { PreviewDocument } from "./document.ts";

/** Where every preview stands. */
export const PREVIEW_PATH = "/api/v1/files/preview/";

const WAIT_MS = 15_000;
/** One page shows a few at once. More than these come from a mistake. */
const MOST_WAITING = 16;
/** A picture brings all of itself, so they are counted by their size as well. */
const MOST_LETTERS = 48 << 20;

interface Waiting extends PreviewDocument {
  readonly session: string;
  readonly until: number;
}

export class Previews {
  readonly #waiting = new Map<string, Waiting>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** The address for the frame. */
  put(session: string, document: PreviewDocument): string {
    this.#sweep();
    const letters = [...this.#waiting.values()].reduce((sum, { body }) => sum + body.length, 0);
    if (this.#waiting.size >= MOST_WAITING || letters + document.body.length > MOST_LETTERS)
      throw new ApiError(429, "ERR_TOO_MANY", "too many previews wait. Try again soon", "safe");
    const id = randomBytes(24).toString("base64url");
    this.#waiting.set(id, { ...document, session, until: this.#now() + WAIT_MS });
    return `${PREVIEW_PATH}${id}`;
  }

  /** The document of an address, or null. Afterwards the address is worth nothing, also when somebody else has asked. */
  take(id: string, session: string): PreviewDocument | null {
    this.#sweep();
    const found = this.#waiting.get(id);
    this.#waiting.delete(id);
    return found?.session === session ? found : null;
  }

  #sweep(): void {
    const now = this.#now();
    for (const [id, { until }] of this.#waiting) if (until <= now) this.#waiting.delete(id);
  }
}
