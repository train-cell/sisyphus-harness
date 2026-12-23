/**
 * The settings of a model that nobody has measured. They are the plain baseline of the program and take nothing for granted: no Code Mode,
 * no tool that has to be found first, and one call after the other. They say nothing about the model, so its profile is unverified.
 */
import type { ContractTypes } from "@harness/protocol";
import { canonicalSha256 } from "@harness/protocol";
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
  output_limits: { max_output_tokens: 4_096, max_tool_output_bytes: 16_384 },
  parallelism: 1,
  retry: {
    max_attempts: 2,
    backoff_base_ms: 500,
    retry_on: ["rate_limit", "overloaded", "server_error", "timeout", "connection", "cut"],
  },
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
