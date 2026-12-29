/** How much a model works on an answer (plan §8.1, "effort per task type"). Each model takes other levels, and only its owner says which. */
import type { Effort, ModelInfo } from "./types.ts";

/** From the least to the most. */
export const EFFORT_LEVELS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly Effort[];

/** What a model can take: `none` is a level for some servers with the form of OpenAI, which take tools only with it. */
export type TakenEffort = Effort | "none";

export const isEffort = (word: string): word is Effort =>
  (EFFORT_LEVELS as readonly string[]).includes(word);

/** The words as levels, or null when they are none: known ones, each once. `none` is a level only where the server knows the word. */
export function effortsIn(words: readonly unknown[], knowsNone: boolean): TakenEffort[] | null {
  const isKnown = (word: unknown): word is TakenEffort =>
    typeof word === "string" && (isEffort(word) || (word === "none" && knowsNone));
  if (words.length === 0 || new Set(words).size !== words.length) return null;
  return words.every(isKnown) ? [...words] : null;
}

/**
 * The level that goes to a model which takes these ones: the one that is wanted, or else the next lower one, so that nobody pays for more
 * than they have asked for. A model that takes nothing so low gets its lowest: without a word it would work with a level of its own. `none`
 * is taken only when there is nothing else. Undefined: nobody has said that the model takes any.
 */
export function effortFor(efforts: ModelInfo["efforts"], wanted: Effort): TakenEffort | undefined {
  if (efforts === undefined || efforts.length === 0) return undefined;
  const taken = EFFORT_LEVELS.filter((level) => efforts.includes(level));
  const at = EFFORT_LEVELS.indexOf(wanted);
  return taken.findLast((level) => EFFORT_LEVELS.indexOf(level) <= at) ?? taken[0] ?? "none";
}
