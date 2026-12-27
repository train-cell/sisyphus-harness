/**
 * What the owner hears when the kernel does not take an answer about a change of the harness (decision D67). Every code that a device can get
 * from the acts of `device.ts` has its sentence here, and one that comes later gets the last sentence: nothing was done, and where to do it.
 */
import { KernelError } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { type Language, say, type WordKey } from "./words.ts";

export type Act = "approve" | "reject" | "rollback";

type Sentence = WordKey | Readonly<Partial<Record<Act, WordKey>> & { readonly else: WordKey }>;

const DAMAGED = "change_damaged";
const SENTENCES: Readonly<Record<string, Sentence>> = {
  // No device of the owner answers here, or the kernel does not take the one that did.
  ERR_DEVICE_UNAVAILABLE: { rollback: "undo_at_computer", else: "change_at_computer" },
  ERR_UNAUTHENTICATED: { rollback: "undo_at_computer", else: "change_at_computer" },
  // The owner has taken its mark back, or it never had a right to this.
  ERR_DENIED: "change_no_right",
  ERR_TOO_MANY_TRIES: "refused_too_many_codes",
  // The question is not open any more, or it has another answer already.
  ERR_APPROVAL_EXPIRED: "change_question_over",
  ERR_APPROVAL_DRIFT: "change_question_over",
  ERR_COMMAND_CONFLICT: { rollback: "change_not_taken", else: "change_question_over" },
  // Somebody has decided meanwhile.
  ERR_INVALID_TRANSITION: { rollback: "undo_over", else: "change_closed" },
  // Only the computer decides these.
  ERR_OWNER_MERGES: { rollback: "undo_at_computer", else: "change_owner_merges_reply" },
  ERR_ASKS_FOR_RIGHTS: "change_rights",
  ERR_HUMAN_DRIFT_DETECTED: { rollback: "undo_edited", else: "change_too_old" },
  ERR_LATER_CHANGES: "change_not_taken",
  ERR_STALE_BASE: "change_too_old",
  ERR_EVOLUTION_OFF: "change_switched_off",
  ERR_GROWTH_OFF: "change_switched_off",
  // Only the reason of the owner can break a rule here: everything else of the call is ours.
  ERR_CONTRACT_RULE: { reject: "change_reason_refused", else: "change_not_taken" },
  ERR_SCHEMA_LENGTH: { reject: "change_reason_refused", else: "change_not_taken" },
  ERR_APPROVAL_TAMPERED: DAMAGED,
  ERR_ARTIFACT_CORRUPT: DAMAGED,
  ERR_ARTIFACT_PATH: DAMAGED,
  ERR_LEDGER_CORRUPT: DAMAGED,
  ERR_MANIFEST_MISMATCH: DAMAGED,
  // The change itself was found a moment before, so what is not there is something that belongs to it, such as its files.
  ERR_NOT_FOUND: DAMAGED,
  ERR_LOW_DISK: "change_no_room",
  ERR_LOCKED: { rollback: "undo_busy", else: "change_busy" },
  ERR_RECONCILE_REQUIRED: { rollback: "undo_busy", else: "change_busy" },
};
/** The codes that have a sentence of their own, for the test that asks the kernel's list. */
export const KNOWN_REFUSALS: readonly string[] = Object.keys(SENTENCES);

/** Whether the kernel says that what it was asked for is damaged. To ask again helps nobody then. */
export const isDamage = (error: unknown): error is KernelError =>
  error instanceof KernelError && SENTENCES[error.code] === DAMAGED;

/** The sentence for one code of the kernel. `command` does the same at the computer. */
export function refusalText(
  code: string,
  act: Act,
  values: { readonly id: string; readonly command: string },
  language: Language,
): string {
  const found = SENTENCES[code] ?? "change_not_taken";
  const key = typeof found === "string" ? found : (found[act] ?? found.else);
  return say(key, language, values);
}

/** What breaks the form of a call, such as a code that is none: the client refuses it before it is sent, and it does so each time. */
const isFormError = (code: string): boolean => code.startsWith("ERR_SCHEMA_");

/** Whether the act was refused. Any other error of the kernel's client leaves open what was decided. */
export const isRefusal = (error: KernelError): boolean =>
  error.outcome === "answered" || isFormError(error.code);

/** Whether this refusal of a yes can be about its code. The kernel says the same about a wrong code and about a device that may not decide. */
export const maybeWrongCode = (code: string): boolean => code === "ERR_DENIED" || isFormError(code);

/**
 * The code of a refusal, or the error itself again when the kernel has given no word: the message is then handled once more, with the same
 * command, and the kernel does nothing twice.
 */
export function refusalOf(error: unknown): string {
  if (error instanceof KernelError && isRefusal(error)) return error.code;
  if (error instanceof GatewayError && error.code === "ERR_DEVICE_UNAVAILABLE") return error.code;
  throw error;
}
