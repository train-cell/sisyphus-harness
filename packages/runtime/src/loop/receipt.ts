/** The receipt that ends a run (plan H1, H4 step 6). It says what is known, and what is not known stays visible. */
import { decode } from "@harness/protocol";
import type { ResultReceipt, RunAccount } from "../kernel/run-store.ts";
import type { Stop } from "./control.ts";
import type { ANSWER_MISSING } from "./ends.ts";
import type { CheckResult, TaskContract } from "./ports.ts";
import type { Usage } from "./spend.ts";
import { missing, verdict } from "./verify.ts";

/** Said once, before the receipt of a run that nothing has failed in: why it has done nothing all the same, or null. */
export type Undone = (checks: readonly CheckResult[]) => Promise<typeof ANSWER_MISSING | null>;

export interface RunFacts extends RunAccount {
  /** Null when the model had nothing more to do. Then the checks decide. */
  readonly stop: Extract<Stop, { kind: "end" }> | null;
  readonly results: readonly CheckResult[];
  /** What the receipt says beside `succeeded`. Null or absent: nothing. */
  readonly undone?: typeof ANSWER_MISSING | null;
  /** Handles of the last answer. */
  readonly answer: readonly string[];
  readonly usage: Usage;
  /** What the person has said to the run while it worked, oldest first. */
  readonly heard?: readonly string[];
  /** Whether `rewind` would bring something back (`RunStore.canRewind`). */
  readonly canRewind: boolean;
  readonly startedUtc: string;
  readonly nowMs: number;
}

/** What the contract of a receipt takes: so many messages, and of each one so many signs. */
const MOST_HEARD = 1_000;
const MOST_SIGNS = 4_096;

/** The words of the person as the receipt has them. The newest ones count when there are too many. Whole, they stand in the record. */
const wordsOf = (heard: readonly string[]): string[] =>
  heard
    .filter((words) => words !== "")
    .slice(-MOST_HEARD)
    .map((words) =>
      words.length <= MOST_SIGNS
        ? words
        : `${words.slice(0, MOST_SIGNS - 1).replace(/[\ud800-\udbff]$/, "")}…`,
    );

export function receiptOf(contract: TaskContract, facts: RunFacts): ResultReceipt {
  const { stop } = facts;
  const checks = contract.acceptance_checks.map(
    (check) =>
      facts.results.find((result) => result.check_id === check.check_id) ??
      missing(check, "The run ended before this check."),
  );
  const problem = stop === null ? verdict(contract.acceptance_checks, checks) : stop.reason;
  const reason = problem ?? facts.undone ?? null;
  const evidence = checks.flatMap((check) =>
    check.evidence === undefined ? [] : [check.evidence],
  );
  // A clock that was set back must not give a run that ended before it began.
  const finished = Math.max(facts.nowMs, Date.parse(facts.startedUtc));
  return decode("ResultReceipt", {
    run_id: contract.run_id,
    terminal_state: problem === null ? "succeeded" : (stop?.terminal ?? "failed"),
    ...(reason === null ? {} : { state_reason: reason }),
    checks,
    evidence: [...new Set([...facts.answer, ...evidence])],
    base_revision: contract.base_revision,
    approvals: [...facts.approvals],
    outstanding_effects: [...facts.openEffects],
    started_utc: facts.startedUtc,
    finished_utc: new Date(finished).toISOString(),
    usage: facts.usage,
    corrections: wordsOf(facts.heard ?? []),
    rollback_available: facts.canRewind,
  });
}
