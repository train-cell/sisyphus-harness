/** A small tokenizer in the form of a real model's folder: each of its words is one token, and so is each word that it does not know. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeTokenizer(models: string, name: string, words: readonly string[]): void {
  mkdirSync(join(models, name), { recursive: true });
  const tokenizer = {
    version: "1.0",
    truncation: null,
    padding: null,
    added_tokens: [],
    normalizer: null,
    pre_tokenizer: { type: "WhitespaceSplit" },
    post_processor: null,
    decoder: null,
    model: {
      type: "WordLevel",
      vocab: Object.fromEntries(["?", ...words].map((word, id) => [word, id])),
      unk_token: "?",
    },
  };
  writeFileSync(join(models, name, "tokenizer.json"), JSON.stringify(tokenizer));
}
