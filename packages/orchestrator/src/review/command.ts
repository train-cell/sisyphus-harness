/**
 * What the automatic review may look at (plan §6.2). Everything here is decided by fixed rules before a model is asked, and the kernel decides
 * it again before a command starts, so nothing rests on this file alone.
 */
import type { ContractTypes } from "@harness/protocol";
import { type ActionRequest, byForm, type Question, visible } from "@harness/tools";

type Mode = ContractTypes["RunMode"];

/** The person has said in these modes that not every step is asked about. */
const REVIEWED: readonly Mode[] = ["worktree", "accept_edits"];
/** Nobody judges more than this at a glance. */
const MOST_LETTERS = 4_000;

export const REVIEW_FLAG = {
  flag_id: "trust.auto_review",
  what: "Another model answers questions about ordinary commands in the sandbox, in the modes worktree and accept-edits. Whatever cannot be undone or leaves this computer still comes to you. Only you can switch it",
} as const;

/** The command as one text, or null when the request is about something else. */
export function commandIn(request: ActionRequest | null): string | null {
  const { argv, shell } = request?.command ?? {};
  return shell ?? (argv === undefined ? null : JSON.stringify(argv));
}

/** Why only a person answers this question. Null when a review may be asked. */
export function whyAPerson({
  contract,
  request,
  ring,
  answeredBy,
  inKernel,
}: Question): string | null {
  const command = commandIn(request);
  if (command === null || !inKernel) return "it is no command in the sandbox";
  if (answeredBy !== "review" || ring !== null) return "only a person may allow it";
  if (!REVIEWED.includes(contract.mode)) return "in this mode a person is asked";
  if (command.length > MOST_LETTERS) return "it is too long to be judged at a glance";
  if (visible(command) !== command) return "it has signs that nobody sees";
  if (byForm(command) !== command) return "a credential stands in it";
  return null;
}
