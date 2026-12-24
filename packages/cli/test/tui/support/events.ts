/** Events of a run as the kernel writes them, for tests of what a surface makes of them. */
import type { ContractTypes, JsonValue } from "@harness/protocol";
import type { RunEvent } from "../../../src/show/events.ts";

export function told(): (
  type: RunEvent["event_type"],
  payload: { readonly [name: string]: JsonValue },
) => RunEvent {
  let run_seq = 0;
  return (event_type, payload) => {
    run_seq += 1;
    const ts_utc = new Date(Date.UTC(2026, 0, 1, 12, 0, run_seq)).toISOString();
    const at = { schema_version: "1.0.0", run_id: "run-1", session_id: "s-1", run_seq, ts_utc };
    return { ...at, event_type, payload };
  };
}

export const usage = (
  read: number,
  written: number,
  more: { readonly cost_usd?: number | null; readonly [name: string]: string | number | null } = {},
) => ({
  usage: {
    input_uncached_tokens: read,
    input_cached_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: written,
    reasoning_tokens: null,
    cost_usd: 0,
    cost_source: "local_unpriced" as const,
    ...more,
  },
  tokens: read + written,
  cost: more.cost_usd ?? 0,
});

export const receipt = (more: Partial<ContractTypes["ResultReceipt"]> = {}) =>
  ({
    run_id: "run-1",
    terminal_state: "succeeded",
    checks: [{ check_id: "tests", outcome: "passed", detail: "tests: ok" }],
    evidence: [],
    base_revision: null,
    approvals: [],
    outstanding_effects: [],
    started_utc: "2026-01-01T12:00:00.000Z",
    finished_utc: "2026-01-01T12:00:09.000Z",
    usage: usage(1200, 34).usage,
    corrections: [],
    rollback_available: false,
    ...more,
  }) as unknown as ContractTypes["ResultReceipt"];
