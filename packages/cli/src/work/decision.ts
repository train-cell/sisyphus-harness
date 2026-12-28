/** The answer of the person at this computer to one question. */
import type { ContractTypes } from "@harness/protocol";

type Approval = Pick<ContractTypes["ApprovalRecord"], "approval_id" | "decision_revision">;

export const decisionOn = (
  approval: Approval,
  isYes: boolean,
  surface: ContractTypes["Surface"] = "tui",
): ContractTypes["ApprovalDecision"] => ({
  approval_id: approval.approval_id,
  decision: isYes ? "approved" : "denied",
  decided_by: { kind: "owner", id: "owner" },
  decided_by_surface: surface,
  decision_revision: approval.decision_revision,
  decided_utc: new Date().toISOString(),
});
