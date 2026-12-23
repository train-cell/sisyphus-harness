/**
 * From the word of the kernel to a yes or a no (plan §6.2): what the rules leave open goes to the approver, and some of its
 * answers count only together with an approval in the kernel.
 */
import type { TaskContract } from "@harness/runtime";
import type { KernelAccess } from "../kernel/access.ts";
import { visible } from "../text.ts";
import type { ActionRequest } from "../tool.ts";
import type { Approver, PermissionAnswer } from "./approver.ts";

export type Decision =
  | {
      readonly allow: true;
      /** For the kernel, which uses it once. */
      readonly approvalId?: string;
    }
  | { readonly allow: false; readonly code: string; readonly reason: string };

export type Refusal = Extract<Decision, { allow: false }>;

export interface Judges {
  readonly contract: TaskContract;
  readonly kernel: KernelAccess;
  readonly approver?: Approver;
}

export interface OpenQuestion {
  readonly tool: string;
  readonly summary: string;
  /** Null when only a hook asks. */
  readonly request: ActionRequest | null;
  readonly answer: PermissionAnswer | null;
  readonly hookAsk: string | null;
}

/** `inKernel`: the kernel starts the command of the request itself, and looks at the approval while it does. */
export async function askSomebody(
  { contract, approver }: Omit<Judges, "kernel">,
  { tool, summary, request, answer, hookAsk }: OpenQuestion,
  inKernel: boolean,
  signal: AbortSignal,
): Promise<Decision> {
  const reason = [hookAsk, answer?.reason].filter((why) => why != null).join("; ");
  if (approver === undefined) {
    return no("ERR_APPROVAL_REQUIRED", `somebody has to allow this first: ${reason}`);
  }
  const answeredBy = answer?.answered_by ?? "review";
  const ring = answer?.ring ?? null;
  const given = await approver.ask(
    { contract, tool, summary: visible(summary), request, reason, answeredBy, ring },
    signal,
  );
  if (!given.yes) return no("ERR_APPROVAL_DENIED", `it was not allowed: ${given.reason}`);
  const isCommand = inKernel && request?.permission === "process_exec";
  if (!isCommand && (request === null || answeredBy !== "person")) return { allow: true };
  // What only a person may allow has to be in the kernel: a yes that this process claims is no yes of a person.
  if (given.approvalId === undefined || !isCommand) {
    const text = `only a person can allow this, and the kernel has no approval for it: ${reason}`;
    return no("ERR_APPROVAL_REQUIRED", text);
  }
  return { allow: true, approvalId: given.approvalId };
}

export type Asked = Pick<OpenQuestion, "request" | "answer">;

/**
 * An answer can take minutes, and the rules of now count, not those of before the question. A yes also answers only what was
 * asked: when the rules now want another one, it is none.
 */
export async function rulesChanged(
  kernel: KernelAccess,
  requests: readonly ActionRequest[],
  asked: readonly Asked[],
  signal: AbortSignal,
): Promise<Refusal | null> {
  for (const request of requests) {
    const now = await kernel.check(request, signal);
    if (now.verdict === "deny") return denied(now);
    const before = asked.find((question) => question.request === request)?.answer;
    if (now.verdict === "ask" && before?.answered_by !== now.answered_by) {
      const text = `the rules changed while somebody answered, and now they ask again: ${now.reason}`;
      return no("ERR_APPROVAL_REQUIRED", text);
    }
  }
  return null;
}

/** Whether something may happen that is no call of a tool, for example the start of a server. */
export async function mayHappen(
  judges: Judges,
  about: { readonly tool: string; readonly summary: string; readonly request: ActionRequest },
  signal: AbortSignal,
): Promise<Decision> {
  const answer = await judges.kernel.check(about.request, signal);
  if (answer.verdict === "deny") return denied(answer);
  if (answer.verdict === "allow") return { allow: true };
  return askSomebody(judges, { ...about, answer, hookAsk: null }, false, signal);
}

export function denied(answer: PermissionAnswer): Refusal {
  const code = answer.ring === "ring_0" ? "ERR_RING0" : "ERR_DENIED";
  return no(code, `${answer.reason} (${answer.rule_id})`);
}

export const no = (code: string, reason: string): Refusal => ({ allow: false, code, reason });
