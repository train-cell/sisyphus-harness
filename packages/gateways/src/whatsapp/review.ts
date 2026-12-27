/**
 * The changes of the harness that wait for the owner, as the owner sees them on WhatsApp (plan §13 function 3, H15, Appendix B; R3).
 *
 * A change that waits gets one card in the owner's private chat, with the number that the owner reads (`SIS-42`) in the same book as the cards
 * of questions (`change-cards.ts`). `diff` shows its lines, and `approve`, `reject` and `rollback` go to the kernel over the device of the owner
 * (`change-answer.ts`, `undo.ts`). The kernel decides, and with its own code (decision D67). This file has what the program gives this layer
 * about a change, the words of a card, and the lines of the daily digest.
 */
import { BRAND } from "@harness/protocol";
import type { AtComputer, ChangeVersion } from "./approvals.ts";
import { type Language, say } from "./words.ts";

export type Ring = "ring_0" | "ring_1" | "ring_2a" | "ring_2b";

/** What kind of part a change is about, in the words that the program uses for it everywhere. The program that connects this layer gives them. */
export type KindWords = Readonly<Record<Exclude<Language, "both">, string>>;

const RING: Readonly<Record<Ring, string>> = {
  ring_0: "Ring 0",
  ring_1: "Ring 1",
  ring_2a: "Ring 2A",
  ring_2b: "Ring 2B",
};

/** What the ring and the kind are in a sentence. */
export const partOf = ({ ring, kind }: { ring: Ring; kind: KindWords }, language: Language) => ({
  ring: RING[ring],
  kind: kind[language === "el" ? "el" : "en"],
});

/** What the owner needs of a change that waits, as the kernel tells it now. A number that the kernel did not measure is null. */
export interface ChangeFacts extends ChangeVersion {
  readonly artifact_id: string;
  readonly ring: Ring;
  readonly kind: KindWords;
  readonly summary: string;
  readonly status: string;
  /** `automatic` changes are lines of the daily digest; `owner` ones wait for a card; `owner_merge` ones are merged at the computer. */
  readonly decides: "automatic" | "owner" | "owner_merge" | null;
  readonly regression: "passed" | "failed" | "open" | "not_needed" | null;
  readonly critic: "approve" | "reject" | null;
  readonly trial_cost_usd: number | null;
  readonly saving_30d_usd: number | null;
}

/**
 * The lines of a change, all of them, with the version that they were read from. Or the reason why they are not shown on WhatsApp: a yes stands
 * on them, so a part of them is never shown as if it were everything.
 */
export type DiffView =
  | { readonly kind: "lines"; readonly version: ChangeVersion; readonly lines: readonly string[] }
  | { readonly kind: "not_shown"; readonly why: NotShown };
export type NotShown = "too_big" | "not_text" | "secret" | "hidden" | "program";

/** A change as the owner is asked about it when it goes back. */
export interface NamedChange {
  readonly candidate_id: string;
  /** Its number as the owner reads it at the computer. */
  readonly short: string;
  /** What it does, in the words of whoever proposed it. */
  readonly what: string;
}

/** The change that the words of the owner name, for taking it back, and how it stands. */
export type UndoView =
  | { readonly kind: "none" }
  | { readonly kind: "many" }
  /** It is over, it still waits for its first answer, or it goes back only at the computer. */
  | { readonly kind: "over" | "waits" | "at_computer"; readonly change: NamedChange }
  | {
      readonly kind: "goes_back";
      readonly change: NamedChange;
      readonly ring: Ring;
      readonly part: string;
      readonly part_kind: KindWords;
      /** The later changes of the same part. They stand on this one, so they go with it. */
      readonly later: readonly NamedChange[];
    };

/** Where a change is in the kernel, for the digest: being tried (the gate judges its trial, or it is in shadow or canary), in use, or taken back. */
export type MovedStatus = "evaluating" | "shadow" | "canary" | "promoted" | "rolled_back";

/** A change that has moved since the last digest, as the kernel has it: its status, when it last moved, and why it was taken back. */
export interface MovedChange {
  readonly candidate_id: string;
  readonly ring: Ring;
  readonly kind: KindWords;
  readonly summary: string;
  readonly status: MovedStatus;
  readonly decides: ChangeFacts["decides"];
  /** The time of the kernel's last word on the change, in milliseconds. */
  readonly updated_ms: number;
  /** The kernel's own words for a change that was taken back; null otherwise. */
  readonly reason: string | null;
}

/**
 * What the program gives this layer: the changes that wait, the present state of one of them, its lines, the change that goes back, and the
 * changes that have moved (for the digest). The program that connects to the kernel is the caller's (the CLI); this layer does not import it.
 */
export interface ReviewPort {
  waiting(): Promise<ChangeFacts[]>;
  present(candidate_id: string): Promise<ChangeFacts | null>;
  diff(candidate_id: string): Promise<DiffView>;
  /** The change with this ID, with an ID that begins so, or the newest one in use of the part with this name. */
  undoable(typed: string): Promise<UndoView>;
  moved(): Promise<MovedChange[]>;
}

/** Whether a change gets a card: it waits for the owner. A change that the gate decided alone is a line of the digest. */
export function isCard(facts: ChangeFacts): boolean {
  return facts.status === "awaiting_approval" && facts.decides !== "automatic";
}

const money = (usd: number): string => `${usd.toFixed(2)} USD`;

/** The facts of the card, in the language of the owner. A number that was not measured is said so, and never shown as 0. */
function factsOf(facts: ChangeFacts, language: Language): string {
  const cost =
    facts.trial_cost_usd === null
      ? say("fact_cost_not", language)
      : say("fact_cost", language, { usd: money(facts.trial_cost_usd) });
  const saving =
    facts.saving_30d_usd === null
      ? say("fact_saving_not", language)
      : say("fact_saving", language, { usd: money(facts.saving_30d_usd) });
  const regression =
    facts.regression === "passed"
      ? say("fact_regression_ok", language)
      : facts.regression === "failed"
        ? say("fact_regression_failed", language)
        : facts.regression === "not_needed"
          ? say("fact_regression_not_needed", language)
          : say("fact_regression_not", language);
  const critic =
    facts.critic === null
      ? say("fact_critic_not", language)
      : say("fact_critic", language, {
          verdict: facts.critic === "approve" ? "APPROVE" : "REJECT",
        });
  return [cost, saving, regression, critic].join(" · ");
}

/** What the owner does next with a card: the answer here with the code of the kernel's question, or the command for the computer. */
export type NextStep =
  | { readonly at: "phone"; readonly code: string }
  | {
      readonly at: "computer";
      readonly why: AtComputer;
      readonly command: string;
      /** A device of the owner answers here, so a no can be said here all the same. */
      readonly takesNo: boolean;
    };

const AT_COMPUTER = {
  no_device: "change_at_computer_card",
  core: "change_owner_merges",
  rights: "change_rights_card",
  refused: "change_refused_card",
} as const;

function nextText(id: string, next: NextStep, language: Language): string {
  if (next.at === "phone") return say("change_answer_card", language, { id, code: next.code });
  const text = say(AT_COMPUTER[next.why], language, { id, command: next.command });
  return next.takesNo ? `${text} ${say("change_no_here", language, { id })}` : text;
}

/** The card of a change that waits, in one language: the number, the ring and the kind, the facts, and what the owner does next. */
function oneCard(
  id: string,
  facts: ChangeFacts,
  language: Language,
  next: NextStep,
  old: string | undefined,
): string {
  const head = say("change_head", language, { id, ...partOf(facts, language) });
  const text = `${head} · ${factsOf(facts, language)}. ${nextText(id, next, language)}`;
  return old === undefined ? text : `${text} ${say("change_new_card", language, { old })}`;
}

/** The card in both languages: the English block, then the Greek one, each one whole. `old` is the card whose place it takes. */
export const cardOf = (id: string, facts: ChangeFacts, next: NextStep, old?: string): string =>
  (["en", "el"] as const).map((language) => oneCard(id, facts, language, next, old)).join("\n");

/** What a change is asked about with, at the computer. */
export const commandFor = (
  verb: "approve" | "reject" | "show",
  { candidate_id }: ChangeVersion,
): string => `${BRAND.command} evolve ${verb} ${candidate_id}`;

/**
 * A reason that the kernel wrote for a change it took back by itself, in the words of a person. The kernel writes three kinds of reason; any
 * other one is said in general words, so that no code of the kernel reaches the chat.
 */
export function takenBackWhy(reason: string | null, language: Language): string {
  if (reason?.startsWith("the new version could not choose"))
    return say("digest_why_choice", language);
  if (reason?.startsWith("the sessions with it were worse"))
    return say("digest_why_worse", language);
  return say("digest_why_other", language);
}

/**
 * The lines of the daily digest: the changes that the gate decided alone and that moved in the window `after` < time <= `until`. One line
 * each, and no card. A change is in the window by its last word in the kernel, so a change that moved before is not told again.
 */
export function digestLines(
  moved: readonly MovedChange[],
  window: { readonly after: number; readonly until: number },
  language: Language,
): string[] {
  return moved
    .filter(
      (change) =>
        change.decides === "automatic" &&
        change.updated_ms > window.after &&
        change.updated_ms <= window.until,
    )
    .map((change) => {
      const fields = { ...partOf(change, language), summary: change.summary };
      if (change.status === "promoted") return say("digest_in_use", language, fields);
      if (change.status === "rolled_back")
        return say("digest_taken_back", language, {
          ...fields,
          why: takenBackWhy(change.reason, language),
        });
      return say("digest_trying", language, fields);
    });
}
