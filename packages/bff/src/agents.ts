/**
 * Who works for a run (plan §8.3, H13 "Work"): its helpers, whoever does a part of it or judges it, and theirs. The program that starts the server reads
 * it from the record, as `/helpers` does in the terminal. What nobody measured is null, and it is never shown as 0.
 */
import type { ContractTypes } from "@harness/protocol";

type Run = ContractTypes["Run"];

export interface RunAgent {
  readonly run_id: string;
  /** What was asked of it, without the words that every helper gets. */
  readonly asked: string;
  readonly state: Run["state"];
  readonly state_reason: string | null;
  /** Its program should be at work and is gone. */
  readonly is_lost: boolean;
  readonly created_at: string;
  /** Null while it has not ended. */
  readonly finished_at: string | null;
  /** So far, or altogether. Null: a price is not known. */
  readonly cost_usd: number | null;
  /** Its models are on this computer and have no price. */
  readonly is_unpriced: boolean;
  /**
   * The newest events of one that works, without the words that a model writes. The page finds out of them what it does now, by the same rules as on its
   * own page. Empty when it has ended.
   */
  readonly newest: readonly ContractTypes["RunEvent"][];
}

export interface RunAgents {
  /** The oldest first, so the number of each stays the same while others come. */
  readonly agents: readonly RunAgent[];
  /** So many more are there and are not in the list. */
  readonly more: number;
}
