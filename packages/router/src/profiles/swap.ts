/**
 * Whether the model of a conversation is still the same one (plan §8.1: "The model in use is never swapped silently"). This says what has
 * changed and what a person can do. It chooses nothing, and nothing here can change the model of a run.
 */
import type { ModelFacts } from "./facts.ts";

/** What a run writes down about its model at the beginning. */
export type ModelStamp = Pick<ModelFacts, "provider" | "model_id" | "version">;

export type SwapChoice = "go_on" | "other_model" | "stop";

export interface SwapNotice {
  readonly kind: "changed" | "another" | "missing";
  readonly text: string;
  readonly choices: readonly SwapChoice[];
}

export const stampOf = ({ provider, model_id, version }: ModelFacts): ModelStamp => ({
  provider,
  model_id,
  version,
});

/** `now` is null when the provider does not offer the model any more. Null: it is the same one, as far as its server tells. */
export function swapNotice(before: ModelStamp, now: ModelStamp | null): SwapNotice | null {
  const was = `${before.provider}/${before.model_id}`;
  if (now === null) {
    const text = `${was} is not there any more, and no other model takes its place by itself`;
    return { kind: "missing", text, choices: ["other_model", "stop"] };
  }
  const is = `${now.provider}/${now.model_id}`;
  const choices = ["go_on", "other_model", "stop"] as const;
  if (was !== is)
    return {
      kind: "another",
      text: `this worked with ${was}, and ${is} is another model`,
      choices,
    };
  if (before.version === now.version) return null;
  const text = `${is} has the same name and is another version now: ${short(before)} → ${short(now)}`;
  return { kind: "changed", text, choices };
}

const short = ({ version }: ModelStamp): string => version.slice(0, 19);
