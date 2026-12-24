/**
 * The fields of a chat request (plan H9, C). Each one is either used, or has the only value that this server can keep, or is a wish about the
 * sampling. Such a wish is checked and not kept, because a run asks the model in its own way, and the answer names it in a header. A field
 * that is not here is refused: what is passed over in silence could have mattered.
 */
import type { JsonValue } from "@harness/protocol";

type Check = (value: JsonValue) => boolean;

const isText: Check = (value) => typeof value === "string" && value.length <= 1_024;
const isTrueOrFalse: Check = (value) => typeof value === "boolean";
const between =
  (least: number, most: number): Check =>
  (value) =>
    typeof value === "number" && value >= least && value <= most;
const isCount: Check = (value) => Number.isSafeInteger(value) && (value as number) > 0;
const isObject: Check = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isEmpty: Check = (value) =>
  value !== null && typeof value === "object" && Object.keys(value).length === 0;

export const USED: ReadonlySet<string> = new Set([
  "model",
  "messages",
  "stream",
  "stream_options",
  "tools",
  "tool_choice",
]);

export interface Rule {
  readonly fits: Check;
  /** What the value has to be. */
  readonly words: string;
}

export const WISHES: Readonly<Record<string, Rule>> = {
  temperature: { fits: between(0, 2), words: "a number from 0 to 2" },
  top_p: { fits: between(0, 1), words: "a number from 0 to 1" },
  presence_penalty: { fits: between(-2, 2), words: "a number from -2 to 2" },
  frequency_penalty: { fits: between(-2, 2), words: "a number from -2 to 2" },
  max_tokens: { fits: isCount, words: "a whole number above 0" },
  max_completion_tokens: { fits: isCount, words: "a whole number above 0" },
  seed: { fits: (value) => Number.isSafeInteger(value), words: "a whole number" },
  parallel_tool_calls: { fits: isTrueOrFalse, words: "true or false" },
  store: { fits: isTrueOrFalse, words: "true or false" },
  metadata: { fits: isObject, words: "an object" },
  prediction: { fits: isObject, words: "an object" },
  user: { fits: isText, words: "a text" },
  safety_identifier: { fits: isText, words: "a text" },
  prompt_cache_key: { fits: isText, words: "a text" },
  prompt_cache_retention: { fits: isText, words: "a text" },
  reasoning_effort: { fits: isText, words: "a text" },
  verbosity: { fits: isText, words: "a text" },
  service_tier: { fits: isText, words: "a text" },
};

export const FIXED: Readonly<Record<string, Rule>> = {
  n: { fits: (value) => value === 1, words: "1, because a run gives one answer" },
  stop: { fits: isEmpty, words: "left out: a run cannot be ended by a word" },
  logprobs: { fits: (value) => value === false, words: "false" },
  top_logprobs: { fits: (value) => value === 0, words: "left out" },
  logit_bias: { fits: isEmpty, words: "left out" },
  modalities: {
    fits: (value) => Array.isArray(value) && value.length === 1 && value[0] === "text",
    words: '["text"]',
  },
  response_format: {
    fits: (value) =>
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      value.type === "text" &&
      Object.keys(value).length === 1,
    words: 'left out or {"type": "text"}: the form of an answer cannot be promised',
  },
};
