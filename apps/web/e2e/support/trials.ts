/**
 * The trial of a change as the arena writes it into the kernel (`python/harness_eval/arena/record.py`): one run for each version, with every
 * attempt, its end and its report. The attempts are made up here. Where the kernel keeps them, counts them and reads them is its own work.
 */
import { createHash } from "node:crypto";
import type { ContractTypes } from "@harness/protocol";
import type { Workshop } from "../../../../packages/cli/test/support/workshop.ts";

type Attempt = ContractTypes["ArenaAttempt"];

export interface Shown {
  readonly solved: number;
  readonly of: number;
  readonly firstTry: number;
  readonly tokensEach: number;
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** One group of tasks of a trial, with what each version did there. */
export interface Group {
  readonly suite: string;
  readonly model: string;
  readonly arms: Readonly<Record<string, Shown>>;
}

/** Registers the trial of a change and writes down one run for each version and each group of tasks. A change has one trial and no other. */
export async function trial(
  { at }: Workshop,
  candidate_id: string,
  ...groups: readonly Group[]
): Promise<void> {
  const experiment_id = `trial-${candidate_id}`;
  await at.system.call("arena.register_experiment", {
    ...{ experiment_id, candidate_id, hypothesis: "Κρατά και τον κλάδο" },
    ...{ primary_outcome: "solved", margin: 0.1, max_attempts: 3, stopping_rule: "at the end" },
    ...{ scorer_sha256: digest("scorer"), registered_utc: new Date().toISOString() },
    verdict: null,
  });
  const runs = groups.flatMap(({ suite, model, arms }) =>
    Object.entries(arms).map(([name, shown]) => ({ suite, model, name, shown })),
  );
  for (const { suite, model, name, shown } of runs) {
    const now = new Date().toISOString();
    const attempts = Array.from(
      { length: shown.of },
      (_, index): Attempt => ({
        ...{ task_id: `task-${index}`, repetition: 0, attempt: index + 1 },
        outcome: index < shown.solved ? "solved" : "failed",
        ...{ isolation: "macos-sandbox-exec", turns: 3, tool_errors: 0, wall_ms: 900 },
        evidence_sha256: digest(`${experiment_id} ${suite} ${name} ${index}`),
        usage: {
          ...{ input_uncached_tokens: 900, input_cached_tokens: 0, output_tokens: 100 },
          ...{ cost_usd: null, cost_source: "local_unpriced" },
        },
      }),
    );
    await at.system.call("arena.record_run", {
      ...{ arena_run_id: `${experiment_id}-${suite}-${name}`, experiment_id },
      ...{ purpose: "candidate", arm: `${name} 1.0.0`, model_id: model, suite_id: suite },
      ...{ suite_sha256: digest(suite), settings: { seed: 7 }, cache_state: "cold", attempts },
      ...{ started_utc: now, finished_utc: now },
      report: {
        ...{ cells: shown.of, solved: shown.solved, solved_final: shown.solved },
        ...{ solved_first_try: shown.firstTry, tokens_per_success: shown.tokensEach },
      },
    });
  }
}
