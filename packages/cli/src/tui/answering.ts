/**
 * Which key is an answer to a question (plan H13). A key that was meant for something else never is one: not what was typed before the
 * question could be seen, not the end of a word, not Enter alone, not a pasted text. In doubt the key belongs to the message below.
 */

/** A key as the screen has read it: a name, or what it writes. */
export interface Key {
  readonly name: "enter" | "tab" | "paste" | "up" | "down" | "pageUp" | "pageDown" | "other" | null;
  readonly text: string | null;
}

export type Meaning =
  /** An answer, when nothing else comes with it. `held` says so a moment later. */
  | "held"
  | "closer"
  | "up"
  | "down"
  | "pageUp"
  | "pageDown"
  /** The question is before the message now. */
  | "front"
  | "message"
  /** It could have been meant for something else. Nothing happens. */
  | "early"
  | "hint";

type Held = "yes" | "no" | "always";

/** So long a question is on the screen before a key can answer it. */
export const SETTLE_MS = 700;
/** Two keys that follow faster belong to one word. */
const WORD_MS = 500;
/** Whoever has typed so shortly before is still writing. */
const WRITING_MS = 2_000;
/** More keys within this time are a paste, and no answer. */
export const HOLD_MS = 90;

/** With the letters of the same keys on a Greek keyboard. */
const YES = /^[y1υ]$/iu;
const NO = /^[n2]$/i;
const CLOSER = /^[l3λ]$/iu;
const ALWAYS = /^[a4α]$/iu;
/** The key of n, and the first letter of ναι. */
const UNCLEAR = /^ν$/iu;

export class Answering {
  readonly #now: () => number;
  /** Null as long as the question is not on the screen. */
  #since: () => number | null;
  #lastKeyAt: number;
  #isFront = false;
  #held: { readonly answer: Held; readonly text: string } | null = null;
  readonly #hasAlways: boolean;
  /** A letter that looked like an answer and belongs to the message after all. */
  released: string | null = null;

  /** `drawnAt`: when the question came to the screen. A busy computer draws it later than it was asked. */
  constructor(given: {
    readonly now: () => number;
    readonly lastKeyAt: number;
    readonly drawnAt?: () => number | null;
    /** The question has a third answer. Without it that key belongs to the message, as every other one. */
    readonly hasAlways?: boolean;
  }) {
    const asked = given.now();
    this.#now = given.now;
    this.#since = given.drawnAt ?? (() => asked);
    this.#lastKeyAt = given.lastKeyAt;
    this.#hasAlways = given.hasAlways === true;
  }

  take(key: Key, hasDraft: boolean): Meaning {
    const now = this.#now();
    const sinceKey = now - this.#lastKeyAt;
    this.#lastKeyAt = now;
    this.released = this.#held?.text ?? null;
    const wasHeld = this.#held !== null;
    this.#held = null;
    const isMessage = hasDraft && !this.#isFront;
    if (key.name === "paste") return "message";
    if (key.name === "tab" && isMessage) {
      this.#isFront = true;
      this.#since = () => now;
      return "front";
    }
    if (isMessage || wasHeld) return "message";
    if (key.name === "enter") return "hint";
    if (key.name !== null) return key.name === "tab" || key.name === "other" ? "message" : key.name;
    const text = key.text ?? "";
    const isAlways = this.#hasAlways && ALWAYS.test(text);
    const isAnswer = YES.test(text) || NO.test(text) || CLOSER.test(text) || UNCLEAR.test(text);
    if (!isAnswer && !isAlways) return this.#writes();
    const isWord = sinceKey < WORD_MS;
    const since = this.#since();
    if (since === null || now - since < SETTLE_MS)
      return sinceKey < WRITING_MS && !this.#isFront ? this.#writes() : "early";
    if (isWord && !this.#isFront) return this.#writes();
    if (UNCLEAR.test(text)) return "hint";
    if (CLOSER.test(text)) return "closer";
    this.#held = { answer: isAlways ? "always" : YES.test(text) ? "yes" : "no", text };
    return "held";
  }

  /** The answer, when nothing else came after it. To be asked `HOLD_MS` after `held`. */
  held(): Held | null {
    const held = this.#held;
    if (held === null || this.#now() - this.#lastKeyAt < HOLD_MS) return null;
    this.#held = null;
    return held.answer;
  }

  #writes(): Meaning {
    this.#isFront = false;
    return "message";
  }
}
