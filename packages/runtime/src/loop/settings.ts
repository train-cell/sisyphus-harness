/** The numbers of a run that a model profile may set, and the ones that hold without a profile. */
import type { ContractTypes } from "@harness/protocol";
import type { TakenEffort } from "../providers/effort.ts";
import { DEFAULT_RETRY, DEFAULT_SHARED_RETRIES, type RetryRule } from "../retry/policy.ts";
import { DEFAULT_PATIENCE, type Patience } from "./model-call.ts";

export interface RunSettings {
  readonly maxOutputTokens: number;
  /** How much the model works on each answer. Absent: as it does by itself. */
  readonly effort?: TakenEffort;
  /** What the model reads of one tool result. The rest stays behind a handle. */
  readonly maxToolOutputBytes: number;
  /** Calls that run at the same time, when none of them changes anything. */
  readonly parallelism: number;
  readonly retry: RetryRule;
  readonly sharedRetries: number;
  readonly patience: Patience;
  /** How long a tool, a gate or a check may still take after the run was stopped. */
  readonly graceMs: number;
  /** Answers in a row that may be refused, each for another reason, before the run gives up. */
  readonly maxRefusedAnswers: number;
  /** Calls in a row that may be refused by a rule or for want of a yes. Null: somebody is here who can say yes, so there is no end to them. */
  readonly maxRefusedCalls: number | null;
  /** Answers that a reader (`StreamWatch`) may stop in one run. After that it reads along no more. */
  readonly maxStoppedAnswers: number;
}

export const DEFAULT_SETTINGS: RunSettings = {
  maxOutputTokens: 8_192,
  maxToolOutputBytes: 16_384,
  parallelism: 4,
  retry: DEFAULT_RETRY,
  sharedRetries: DEFAULT_SHARED_RETRIES,
  patience: DEFAULT_PATIENCE,
  graceMs: 5_000,
  maxRefusedAnswers: 5,
  maxRefusedCalls: null,
  maxStoppedAnswers: 3,
};

/** The settings of a stored profile (`ProfileSettings`), as far as the loop uses them. */
export function settingsOf(profile: ContractTypes["ProfileSettings"]): Partial<RunSettings> {
  return {
    maxOutputTokens: profile.output_limits.max_output_tokens,
    maxToolOutputBytes: profile.output_limits.max_tool_output_bytes,
    parallelism: profile.parallelism,
    retry: profile.retry,
  };
}
