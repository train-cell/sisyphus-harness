/**
 * The settings of a model that nobody has measured: the plain baseline of the program, which takes nothing for granted. No Code Mode and
 * no tool that has to be found first. They say nothing about the model, so its profile is unverified.
 */
import { type ContractTypes, canonicalSha256 } from "@harness/protocol";
import { DEFAULT_SETTINGS } from "@harness/runtime";
import type { ModelFacts } from "./facts.ts";

export type ModelProfile = ContractTypes["ModelProfile"];
export type ProfileSettings = ContractTypes["ProfileSettings"];

export const CAREFUL: ProfileSettings = {
  edit_format: "anchored",
  direct_tools: [],
  deferred_tools: [],
  code_mode: false,
  effort: {
    question: "medium",
    small_edit: "medium",
    bug_fix: "medium",
    feature: "medium",
    refactor: "medium",
    review: "medium",
    research: "medium",
    bulk: "medium",
  },
  compaction_point_ratio: 0.8,
  procedural_allowance_tokens: 600,
  output_limits: {
    max_output_tokens: DEFAULT_SETTINGS.maxOutputTokens,
    max_tool_output_bytes: DEFAULT_SETTINGS.maxToolOutputBytes,
  },
  parallelism: DEFAULT_SETTINGS.parallelism,
  retry: DEFAULT_SETTINGS.retry,
};

/** One ID for one exact model, so that a second proposal for it takes the place of the first. */
export function profileIdOf({ model_id, version }: ModelFacts): string {
  return `model-${canonicalSha256({ model_id, version }).slice(0, 24)}`;
}

export function carefulProfile(facts: ModelFacts, nowUtc: string): ModelProfile {
  return {
    profile_id: profileIdOf(facts),
    model_id: facts.model_id,
    model_version: facts.version,
    status: "unverified",
    settings: CAREFUL,
    updated_at: nowUtc,
  };
}
