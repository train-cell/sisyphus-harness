/**
 * The task contract (plan H1) for the demo. It is built through the protocol's decoder, so an invalid
 * contract is refused before any file is written.
 */
import { type ContractTypes, decode } from "@harness/protocol";

export type TaskContract = ContractTypes["TaskContract"];
export type ReceiptType = ContractTypes["ResultReceipt"];

export interface ContractInput {
  runId: string;
  sessionId: string;
  projectId: string;
  displayName: string;
  root: string;
  baseRevision: string;
  goal: string;
}

export function buildContract(input: ContractInput): TaskContract {
  return decode("TaskContract", {
    run_id: input.runId,
    session_id: input.sessionId,
    project: { project_id: input.projectId, root: input.root, display_name: input.displayName },
    base_revision: input.baseRevision,
    contract_revision: 1,
    goal: input.goal,
    acceptance_checks: [
      {
        check_id: "chk-1",
        kind: "command",
        description: "Τα tests του έργου περνούν",
        target: "node --test --test-reporter=tap",
        required: true,
      },
    ],
    mode: "accept_edits",
    editable_scope: ["src/paginate.js", "test/paginate.test.js"],
    tool_classes: ["read", "edit", "test"],
    privacy: { local_only: true, allowed_providers: ["replay"] },
    caps: { max_tokens: 200000, max_cost_usd: 1.5, max_wall_ms: 900000, max_turns: 40 },
  });
}
