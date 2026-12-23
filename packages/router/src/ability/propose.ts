/** The profile that a measurement proposes (plan §8.1). It stays unverified until the gate has compared it with the baseline. */
import type { ContractTypes } from "@harness/protocol";
import { CAREFUL, carefulProfile, type ModelProfile } from "../profiles/careful.ts";
import type { ModelFacts } from "../profiles/facts.ts";
import type { AbilityResult } from "./exam.ts";

export type EditFormat = ContractTypes["ProfileSettings"]["edit_format"];

/** How exact edits came out in one format. */
export interface FormatTrial {
  readonly format: EditFormat;
  readonly attempts: number;
  readonly passed: number;
}

/** The formats that are worth a look: none when the plain one never failed. */
export function otherFormats(inUse: EditFormat, result: AbilityResult | undefined): EditFormat[] {
  if (result === undefined || result.passed === result.attempts) return [];
  return (["anchored", "replace", "patch"] as const).filter((format) => format !== inUse);
}

/**
 * Only what the exercises have shown changes the careful settings. Another edit format has to be right every time where the plain one
 * was not, and calls side by side end only when the model never made two of them in one answer.
 */
export function proposedProfile(
  facts: ModelFacts,
  results: readonly AbilityResult[],
  trials: readonly FormatTrial[],
  nowUtc: string,
): ModelProfile {
  const together = results.find(({ task_family }) => task_family === "parallel_tools");
  const better = trials.find(({ attempts, passed }) => attempts > 0 && passed === attempts);
  return {
    ...carefulProfile(facts, nowUtc),
    settings: {
      ...CAREFUL,
      edit_format: better?.format ?? CAREFUL.edit_format,
      parallelism: together?.passed === 0 ? 1 : CAREFUL.parallelism,
    },
  };
}
