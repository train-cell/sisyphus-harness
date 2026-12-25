/**
 * The pairing of a device (plan Appendix C "Pairing"). The owner asks for a code at this computer, and the device types it on its own
 * network. The code is four words. The kernel makes the invitation, and this server keeps it with the words for two minutes only, and
 * counts the wrong words. After five wrong words the invitation is dropped, and the owner asks for another one.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors.ts";
import type { Grant } from "./sessions.ts";

/** Sixty-four short words that people read and type alike: six bits each, so four words are twenty-four bits. */
export const WORDS: readonly string[] = [
  "apple",
  "arrow",
  "aspen",
  "badge",
  "basin",
  "beach",
  "bison",
  "brick",
  "cabin",
  "cargo",
  "cedar",
  "chalk",
  "cider",
  "cloud",
  "coral",
  "daisy",
  "delta",
  "ember",
  "falcon",
  "fern",
  "flint",
  "forest",
  "garden",
  "glass",
  "harbor",
  "hazel",
  "iris",
  "jade",
  "juniper",
  "kayak",
  "lantern",
  "linen",
  "maple",
  "meadow",
  "mint",
  "moss",
  "nickel",
  "north",
  "oak",
  "olive",
  "orbit",
  "otter",
  "paper",
  "pearl",
  "pine",
  "plum",
  "quartz",
  "raven",
  "river",
  "sable",
  "sail",
  "sage",
  "shell",
  "silver",
  "spruce",
  "stone",
  "tulip",
  "umber",
  "valley",
  "willow",
  "yarrow",
  "zephyr",
  "amber",
  "birch",
]; // prettier-ignore

const WORD_COUNT = 4;
export const OFFER_MS = 2 * 60_000;
const MOST_WRONG = 5;

interface Offer {
  /** A digest of the words, so that the words are not kept in the clear. */
  readonly words: Buffer;
  /** The invitation of the kernel. It is kept only here, for the two minutes. */
  readonly invitation: string;
  /** What the device may see: the grant of the owner who asked for the code. */
  readonly grant: Grant;
  readonly until: number;
  wrong: number;
}

/** Words as the device types them: spaces, commas and dashes between them do not matter, nor capitals. */
const wordsOf = (typed: string): string[] =>
  typed
    .normalize("NFC")
    .toLowerCase()
    .split(/[\s,-]+/)
    .filter(Boolean);

const digest = (words: readonly string[]): Buffer =>
  createHash("sha256").update(words.join(" ")).digest();

export class Pairings {
  readonly #now: () => number;
  #offer: Offer | null = null;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** The words for the kernel's invitation. The one before it is worth nothing from now on. */
  offer(invitation: string, grant: Grant): { readonly words: string; readonly until: number } {
    const words = Array.from({ length: WORD_COUNT }, () => WORDS[randomInt(WORDS.length)] ?? "");
    const until = this.#now() + OFFER_MS;
    this.#offer = { words: digest(words), invitation, grant, until, wrong: 0 };
    return { words: words.join(" "), until };
  }

  /** The invitation of the kernel for these words, and the grant it was asked with. Both are worth nothing afterwards. */
  redeem(typed: string): { readonly invitation: string; readonly grant: Grant } {
    const offer = this.#offer;
    if (offer === null || offer.until <= this.#now()) {
      this.#offer = null;
      throw new ApiError(
        401,
        "ERR_PAIRING",
        "this code is not valid any more. Ask the owner for a new one",
      );
    }
    const words = wordsOf(typed);
    const right = words.length === WORD_COUNT && timingSafeEqual(offer.words, digest(words));
    if (right) {
      this.#offer = null;
      return { invitation: offer.invitation, grant: offer.grant };
    }
    offer.wrong += 1;
    if (offer.wrong >= MOST_WRONG) {
      this.#offer = null;
      throw new ApiError(429, "ERR_TOO_MANY", "too many wrong codes. Ask the owner for a new one");
    }
    throw new ApiError(401, "ERR_PAIRING", "this is not the code of the owner", "safe");
  }

  /** Forgets the code, for example when the owner's session ends. */
  close(): void {
    this.#offer = null;
  }
}
