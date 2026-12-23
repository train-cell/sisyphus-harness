/**
 * The one ResultReceipt of a run (plan §11.3, H1). It is validated by the protocol before it is written,
 * and it is written with the exclusive flag so that a second receipt for the same run cannot replace it.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ContractTypes, decode } from "@harness/protocol";

export interface CostUnits {
  fresh: number | null;
  cached: number | null;
  output: number | null;
  usd: number | null;
  source: "local_unpriced" | "dated_price_table";
}

export interface ReceiptInput {
  runId: string;
  terminalState: "succeeded" | "failed";
  checkId: string;
  checkOutcome: "passed" | "failed";
  checkDetail: string;
  checkEvidence: string;
  evidence: string[];
  baseRevision: string;
  diffSha256: string;
  startedUtc: string;
  finishedUtc: string;
  cost: CostUnits;
}

export function buildReceipt(input: ReceiptInput): ContractTypes["ResultReceipt"] {
  const raw: Record<string, unknown> = {
    run_id: input.runId,
    terminal_state: input.terminalState,
    checks: [
      {
        check_id: input.checkId,
        outcome: input.checkOutcome,
        detail: input.checkDetail,
        evidence: input.checkEvidence,
      },
    ],
    evidence: [...new Set(input.evidence)],
    base_revision: input.baseRevision,
    diff_sha256: input.diffSha256,
    approvals: [],
    outstanding_effects: [],
    started_utc: input.startedUtc,
    finished_utc: input.finishedUtc,
    usage: {
      input_uncached_tokens: input.cost.fresh,
      input_cached_tokens: input.cost.cached,
      output_tokens: input.cost.output,
      cost_usd: input.cost.usd,
      cost_source: input.cost.source,
    },
    corrections: [],
    rollback_available: false,
  };
  if (input.terminalState !== "succeeded") raw.state_reason = "check_failed";
  return decode("ResultReceipt", raw);
}

export function writeReceipt(runDir: string, receipt: ContractTypes["ResultReceipt"]): string {
  const path = join(runDir, "receipt.json");
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return path;
}
