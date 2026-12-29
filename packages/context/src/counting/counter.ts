/**
 * Counts for the context (plan H6). The kernel counts, with the tokenizer of the model when it is here. A count always
 * says whether it is exact or estimated, and when nobody can count, that is an answer too and not a number.
 */
import type {
  CalibratedModel,
  ContractTypes,
  KernelClient,
  TokenizerReport,
} from "@harness/protocol";
import { codeOf } from "../errors.ts";

export type TokenCount = ContractTypes["TokenCount"];
export type TextClass = ContractTypes["TextClass"];

export type Counted =
  | {
      readonly available: true;
      readonly count: TokenCount;
      /** Why the count is worse than it could be, for example a tokenizer file that changed. */
      readonly note?: string;
    }
  | { readonly available: false; readonly reason: string };

export interface CountOptions {
  /** The text is the whole prompt as the server gets it. */
  readonly serialized?: boolean;
  readonly textClass?: TextClass;
}

export interface TokenCounter {
  count(text: string, options?: CountOptions): Promise<Counted>;
}

/** The profile of every count that is made from the letters. */
export const PLAIN_PROFILE = "estimate-without-tokenizer";
/** The same, corrected by what the provider has counted before (plan H6, M5.6). */
export const CALIBRATED_PROFILE = "estimate-calibrated";

/**
 * The counter over the kernel, for one model. `calibrated` is the exact model when the switch `tokenizer.calibrated` is on for it: then a
 * count without a tokenizer file takes what was learned, as long as something was.
 */
export class KernelCounter implements TokenCounter {
  readonly #kernel: Pick<KernelClient, "call">;
  readonly #modelId: string;
  readonly #calibrated: CalibratedModel | null;
  #profile: Promise<TokenizerReport | null> | null = null;
  /** Nobody has found a tokenizer, and until the next request nobody asks again. */
  #isKnownNone = false;
  #asksOnce = false;

  constructor(
    kernel: Pick<KernelClient, "call">,
    modelId: string,
    calibrated: CalibratedModel | null = null,
  ) {
    this.#kernel = kernel;
    this.#modelId = modelId;
    this.#calibrated = calibrated;
  }

  /**
   * A request is made ready, and all its texts are counted in one way. So whether a tokenizer is there is asked once for it, and not for each text.
   * Somebody who looks for the models meanwhile finds one for the next request.
   */
  nextRequest(): void {
    this.#asksOnce = true;
    this.#isKnownNone = false;
  }

  /** The profile that counts, or null when no tokenizer of this model was found. */
  async profile(): Promise<TokenizerReport | null> {
    if (this.#isKnownNone) return null;
    this.#profile ??= this.#best();
    let found: TokenizerReport | null = null;
    try {
      found = await this.#profile;
      this.#isKnownNone = found === null && this.#asksOnce;
    } finally {
      // Only a profile is kept. Somebody may look for the models later, and the next count asks again.
      if (found === null) this.#profile = null;
    }
    return found;
  }

  async count(text: string, options: CountOptions = {}): Promise<Counted> {
    const ask = (profileId: string | null) =>
      this.#kernel.call("tokenizer.count", {
        text: text.toWellFormed(),
        serialized: options.serialized ?? false,
        ...(profileId === null ? {} : { profile_id: profileId }),
        ...(profileId !== null || this.#calibrated === null
          ? {}
          : { calibrated: this.#calibrated }),
        ...(options.textClass === undefined ? {} : { text_class: options.textClass }),
      });
    try {
      const id = (await this.profile())?.profile.profile_id ?? null;
      try {
        return { available: true, count: await ask(id) };
      } catch (error) {
        const code = codeOf(error);
        if (id === null || (code !== "ERR_COUNT_UNAVAILABLE" && code !== "ERR_NOT_FOUND")) {
          throw error;
        }
        // The next count looks for the profile again. This one is made from the letters, and says so.
        this.#profile = null;
        const note =
          "the tokenizer of the model cannot be used now, so this is an estimate without it";
        return { available: true, count: await ask(null), note };
      }
    } catch (error) {
      return { available: false, reason: codeOf(error) };
    }
  }

  async #best(): Promise<TokenizerReport | null> {
    const { profiles } = await this.#kernel.call("tokenizer.list_profiles", {
      model_id: this.#modelId,
    });
    const own = profiles.filter(({ profile }) => profile.tokenizer_file !== null);
    const usable = own.filter(({ parity }) => parity !== "wrong_tokenizer");
    return usable.find(({ profile }) => profile.count_method === "exact") ?? usable.at(-1) ?? null;
  }
}

/** For people: "120 tokens", "about 120 tokens (at most 132)" or that nobody knows. */
export function countText(counted: Counted): string {
  if (!counted.available) return `the number of tokens is not available (${counted.reason})`;
  const { tokens, method, upper_bound } = counted.count;
  return method === "exact"
    ? `${tokens} tokens`
    : `about ${tokens} tokens (at most ${upper_bound})`;
}
