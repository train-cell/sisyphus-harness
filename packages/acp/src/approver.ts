/**
 * The approvals of one prompt, asked of the editor (plan §6.2). A question that the kernel keeps is an approval of the kernel
 * (`trust.approval_create`, with the run and its lease). The editor decides with `session/request_permission`, and the decision is
 * written to the kernel with the owner's connection (`trust.approval_resolve`), so the command runs on the kernel's own record. A
 * question that lives only here is asked of the editor alone. Nothing else gives a yes: not the model, not the output of a tool, and
 * not a request that arrives in a message.
 */
import { randomUUID } from "node:crypto";
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolKind,
} from "@agentclientprotocol/sdk";
import type { ApprovalQuestion, ContractTypes, KernelClient } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import type { Answer, Approver, Question } from "@harness/tools";

/** The calls of the kernel that the approver makes. */
export type Kernel = Pick<KernelClient, "call">;

/** Sends the editor a question and gives back its answer. An aborted signal cancels the question. */
export type Decide = (
  params: RequestPermissionRequest,
  signal: AbortSignal,
) => Promise<RequestPermissionResponse>;

export interface AcpApproverOptions {
  readonly system: Kernel;
  readonly owner: Kernel;
  readonly grant: RunGrant;
  readonly sessionId: string;
  readonly decide: Decide;
}

/** How long the kernel keeps an open question: as long as a prompt may wait for the person at the editor. */
const LIFE_MS = 4 * 3_600_000;
const ALLOW = "allow";
const DENY = "deny";

export const CANCELLED = "the prompt was cancelled";
export const SAID_NO = "the person at the editor said no";
export const NO_ANSWER = "the editor did not answer, so the answer is no";

type Said = "allow" | "deny" | "unanswered" | "cancelled";

const refuse = (reason: string): Answer => ({ yes: false, reason });

const reasonOf = (said: Said): string => {
  if (said === "cancelled") return CANCELLED;
  return said === "unanswered" ? NO_ANSWER : SAID_NO;
};

const kindOf = (tool: string): ToolKind => {
  if (tool === "bash") return "execute";
  if (tool === "write" || tool === "edit") return "edit";
  return "other";
};

/** The decision of the person, as the kernel keeps it. It names the surface that gave it: this editor. */
function decisionOf(
  approval: Pick<ContractTypes["ApprovalRecord"], "approval_id" | "decision_revision">,
  yes: boolean,
): ContractTypes["ApprovalDecision"] {
  return {
    approval_id: approval.approval_id,
    decision: yes ? "approved" : "denied",
    decided_by: { kind: "owner", id: "owner" },
    decided_by_surface: "acp",
    decision_revision: approval.decision_revision,
    decided_utc: new Date().toISOString(),
  };
}

export class AcpApprover implements Approver {
  readonly #options: AcpApproverOptions;

  constructor(options: AcpApproverOptions) {
    this.#options = options;
  }

  async ask(question: Question, signal: AbortSignal): Promise<Answer> {
    if (signal.aborted) return refuse(CANCELLED);
    if (question.request === null || !question.inKernel) {
      const said = await this.#ask(question, signal, null);
      return said === "allow" ? { yes: true } : refuse(reasonOf(said));
    }
    const { run } = this.#options.grant;
    const asked = await this.#options.system.call("trust.approval_create", {
      run_id: run.run_id,
      lease_epoch: run.lease_epoch,
      request: question.request,
      ...(question.wallMs === undefined ? {} : { wall_ms: question.wallMs }),
      ...(question.background === true ? { background: true } : {}),
      life_ms: LIFE_MS,
    });
    const { approval } = asked;
    if (approval.status === "approved") return { yes: true, approvalId: approval.approval_id };
    const said = await this.#ask(question, signal, asked);
    // A cancel leaves the question to the end of the run, which the kernel closes. Any other answer is the person's, kept as it is.
    if (said === "cancelled") return refuse(CANCELLED);
    const yes = said === "allow";
    await this.#options.owner.call("trust.approval_resolve", decisionOf(approval, yes));
    return yes ? { yes: true, approvalId: approval.approval_id } : refuse(reasonOf(said));
  }

  /** The editor's answer to one question. Anything but an allow is no, and an editor that does not answer is no too. */
  async #ask(
    question: Question,
    signal: AbortSignal,
    asked: ApprovalQuestion | null,
  ): Promise<Said> {
    const { sessionId, decide } = this.#options;
    const toolCallId = asked?.approval.approval_id ?? `ask-${randomUUID()}`;
    try {
      const response = await decide(
        {
          sessionId,
          toolCall: {
            toolCallId,
            title: question.summary,
            kind: kindOf(question.tool),
            status: "pending",
          },
          options: [
            { optionId: ALLOW, name: "Allow once", kind: "allow_once" },
            { optionId: DENY, name: "Deny", kind: "reject_once" },
          ],
        },
        signal,
      );
      if (response.outcome.outcome !== "selected") return "cancelled";
      return response.outcome.optionId === ALLOW ? "allow" : "deny";
    } catch {
      // A cancel aborts the question. Any other failure means that the editor did not answer, which is no.
      return signal.aborted ? "cancelled" : "unanswered";
    }
  }
}
