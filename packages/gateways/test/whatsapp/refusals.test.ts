/**
 * What the owner hears when the kernel does not take an answer about a change of the harness (plan §13 function 3, D67; R3). The codes stand here
 * by the act that can meet them, as the kernel gives them to a device: each one has a sentence of its own in both languages. That the kernel gives
 * them is seen with the real kernel in `packages/cli/test/review-device.test.ts` and `review-undo.test.ts`.
 */
import { KernelError } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { GatewayError } from "../../src/core/errors.ts";
import { type Act, KNOWN_REFUSALS, refusalOf, refusalText } from "../../src/whatsapp/refusals.ts";
import { say, type WORDS } from "../../src/whatsapp/words.ts";

type Key = keyof typeof WORDS.en;

/** `trust.approval_resolve`, `promotion.reject` and `promotion.roll_back`, and what each refusal is in the words of the table. */
const REFUSALS: Readonly<Record<Act, Readonly<Record<string, Key>>>> = {
  approve: {
    ERR_DEVICE_UNAVAILABLE: "change_at_computer",
    ERR_UNAUTHENTICATED: "change_at_computer",
    ERR_DENIED: "change_no_right",
    ERR_TOO_MANY_TRIES: "refused_too_many_codes",
    ERR_APPROVAL_EXPIRED: "change_question_over",
    ERR_APPROVAL_DRIFT: "change_question_over",
    ERR_COMMAND_CONFLICT: "change_question_over",
    ERR_INVALID_TRANSITION: "change_closed",
    ERR_NOT_FOUND: "change_damaged",
    ERR_OWNER_MERGES: "change_owner_merges_reply",
    ERR_ASKS_FOR_RIGHTS: "change_rights",
    ERR_STALE_BASE: "change_too_old",
    ERR_EVOLUTION_OFF: "change_switched_off",
    ERR_GROWTH_OFF: "change_switched_off",
    ERR_APPROVAL_TAMPERED: "change_damaged",
    ERR_ARTIFACT_CORRUPT: "change_damaged",
    ERR_ARTIFACT_PATH: "change_damaged",
    ERR_LEDGER_CORRUPT: "change_damaged",
    ERR_MANIFEST_MISMATCH: "change_damaged",
    ERR_LOW_DISK: "change_no_room",
    ERR_LOCKED: "change_busy",
  },
  reject: {
    ERR_DEVICE_UNAVAILABLE: "change_at_computer",
    ERR_UNAUTHENTICATED: "change_at_computer",
    ERR_DENIED: "change_no_right",
    ERR_INVALID_TRANSITION: "change_closed",
    ERR_NOT_FOUND: "change_damaged",
    ERR_CONTRACT_RULE: "change_reason_refused",
    ERR_SCHEMA_LENGTH: "change_reason_refused",
    ERR_LOCKED: "change_busy",
  },
  rollback: {
    ERR_DEVICE_UNAVAILABLE: "undo_at_computer",
    ERR_UNAUTHENTICATED: "undo_at_computer",
    ERR_DENIED: "change_no_right",
    ERR_INVALID_TRANSITION: "undo_over",
    ERR_NOT_FOUND: "change_damaged",
    ERR_OWNER_MERGES: "undo_at_computer",
    ERR_HUMAN_DRIFT_DETECTED: "undo_edited",
    ERR_LATER_CHANGES: "change_not_taken",
    ERR_RECONCILE_REQUIRED: "undo_busy",
    ERR_LOCKED: "undo_busy",
    ERR_ARTIFACT_CORRUPT: "change_damaged",
    ERR_LEDGER_CORRUPT: "change_damaged",
  },
};
const ACTS = Object.keys(REFUSALS) as Act[];
const VALUES = { id: "SIS-7", command: "PROGRAM evolve show cand-7" };

describe("a refusal of the kernel, in the words of a person", () => {
  it.each(ACTS)(
    "each code that a device can get for %s has its sentence in both languages",
    (act) => {
      for (const [code, key] of Object.entries(REFUSALS[act])) {
        expect(KNOWN_REFUSALS, code).toContain(code);
        for (const language of ["en", "el"] as const)
          expect(refusalText(code, act, VALUES, language), `${act} ${code}`).toBe(
            say(key, language, VALUES),
          );
      }
    },
  );

  it("no sentence has a code in it or a blank that nobody has filled, and a code that is new gets the last sentence", () => {
    for (const act of ACTS)
      for (const code of [...KNOWN_REFUSALS, "ERR_SOMETHING_NEW"])
        for (const language of ["en", "el", "both"] as const)
          expect(refusalText(code, act, VALUES, language), `${act} ${code}`).not.toMatch(
            /ERR_|[{}]|undefined/,
          );
    expect(refusalText("ERR_SOMETHING_NEW", "approve", VALUES, "el")).toBe(
      say("change_not_taken", "el", VALUES),
    );
  });

  it("without a word of the kernel there is no refusal: the error goes on, and the message is handled again", () => {
    const errorOf = (code: string, outcome: "not_sent" | "answered" | "unknown_outcome") =>
      new KernelError({ code, message: "words", outcome });
    for (const lost of [
      errorOf("ERR_CONNECTION_LOST", "unknown_outcome"),
      errorOf("ERR_CONNECT", "not_sent"),
      new GatewayError("ERR_REPLY_KEY", "words"),
      new Error("words"),
    ])
      expect(() => refusalOf(lost)).toThrow(lost);
    expect(refusalOf(errorOf("ERR_DENIED", "answered"))).toBe("ERR_DENIED");
    // A reason that is too long never leaves this program.
    expect(refusalOf(errorOf("ERR_SCHEMA_LENGTH", "not_sent"))).toBe("ERR_SCHEMA_LENGTH");
    expect(refusalOf(new GatewayError("ERR_DEVICE_UNAVAILABLE", "words"))).toBe(
      "ERR_DEVICE_UNAVAILABLE",
    );
  });
});
