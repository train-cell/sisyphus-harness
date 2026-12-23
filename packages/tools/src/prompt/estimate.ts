/**
 * How many tokens a text costs, when nobody has counted it (plan H6). The number is an estimate and says so. It is on the
 * high side for the tokenizers of today: English and JSON need fewer than one token for three signs, and a Greek letter
 * needs one at most.
 */
export interface TokenCount {
  readonly tokens: number;
  readonly method: "exact" | "estimated";
}

/** Counts with the tokenizer of a model. Without one the estimate is used. */
export type Counter = (text: string) => Promise<TokenCount>;

const SIGNS_PER_TOKEN = 3;

export function estimate(text: string): number {
  let plain = 0;
  let others = 0;
  for (const letter of text) {
    if (letter.charCodeAt(0) < 128) plain += 1;
    else others += 1;
  }
  return Math.ceil(plain / SIGNS_PER_TOKEN) + others;
}

export const estimated: Counter = async (text) => ({ tokens: estimate(text), method: "estimated" });
