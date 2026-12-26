/**
 * The changes of the harness that wait for the owner, as the owner sees them on WhatsApp (plan §13 function 3, H15, Appendix B; R3).
 *
 * A change that waits gets one card in the owner's private chat, once, with the number that the owner reads (`SIS-42`) in the same book as
 * the cards of questions. `diff` shows its lines. Approve, reject and rollback are the kernel's decisions and the owner's: the kernel gives
 * a device no right to them (`promotion.approve`, `promotion.roll_back` are owner methods, and a device may only answer approvals of
 * questions with `trust.approval_resolve`), so this layer never calls them with the device and says what to type at the computer. A change
 * of Ring 1 is merged by the owner at the computer (the kernel refuses anything else with ERR_OWNER_MERGES). Nothing here says yes to a change.
 */
import { createHash } from "node:crypto";
import { BRAND } from "@harness/protocol";
import type { InboundMessage } from "../core/types.ts";
import { type CardDesk, type CardEntry, isBeforeCard, makeCard } from "./approvals.ts";
import type { Command } from "./commands.ts";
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
const partOf = ({ ring, kind }: { ring: Ring; kind: KindWords }, language: Language) => ({
  ring: RING[ring],
  kind: kind[language === "el" ? "el" : "en"],
});

/** What the owner needs of a change that waits, as the kernel tells it now. A number that the kernel did not measure is null. */
export interface ChangeFacts {
  readonly candidate_id: string;
  readonly artifact_id: string;
  readonly ring: Ring;
  readonly kind: KindWords;
  readonly summary: string;
  readonly status: string;
  readonly candidate_sha256: string;
  readonly baseline_sha256: string | null;
  /** `automatic` changes are lines of the daily digest; `owner` ones wait for a card; `owner_merge` ones are merged at the computer. */
  readonly decides: "automatic" | "owner" | "owner_merge" | null;
  readonly regression: "passed" | "failed" | "open" | "not_needed" | null;
  readonly critic: "approve" | "reject" | null;
  readonly trial_cost_usd: number | null;
  readonly saving_30d_usd: number | null;
}

/** The lines of a change, or the reason why they are not shown on WhatsApp. */
export type DiffView =
  | { readonly kind: "lines"; readonly lines: readonly string[] }
  | { readonly kind: "not_shown"; readonly why: "too_big" | "not_text" | "secret" };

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
 * What the program gives this layer: the changes that wait, the present state of one of them, its lines, and the changes that have moved
 * (for the digest). The program that connects to the kernel is the caller's (the CLI); this layer does not import it.
 */
export interface ReviewPort {
  waiting(): Promise<ChangeFacts[]>;
  present(candidate_id: string): Promise<ChangeFacts | null>;
  diff(candidate_id: string): Promise<DiffView>;
  moved(): Promise<MovedChange[]>;
}

/** The most lines that a message carries, and the most characters. More than this is looked at at the computer. */
export const MAX_DIFF_LINES = 40;
export const MAX_DIFF_CHARS = 3_000;

/** The short code of a change: the first eight signs of its digest, in two groups of four. The owner reads it on the card. */
export function codeOf(candidate_sha256: string): string {
  const hex = createHash("sha256").update(candidate_sha256).digest("hex").slice(0, 8).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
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

/** The card of a change that waits, in one language: the number, the ring and the kind, the facts, and what the owner does next. */
function oneCard(id: string, facts: ChangeFacts, language: Language, command: string): string {
  const head = say("change_head", language, { id, ...partOf(facts, language) });
  const next =
    facts.ring === "ring_1"
      ? say("change_owner_merges", language, { command })
      : say("change_at_computer_card", language, { id, command });
  return `${head} · ${factsOf(facts, language)}. ${next}`;
}

/** The card in both languages: the English block, then the Greek one, each one whole. */
export function cardOf(id: string, facts: ChangeFacts, command: string): string {
  return [oneCard(id, facts, "en", command), oneCard(id, facts, "el", command)].join("\n");
}

/** Sends a card for each change that waits and has none yet for its digest, to the owner's chat. */
export async function sendNewChangeCards(desk: CardDesk, port: ReviewPort): Promise<void> {
  const { book } = desk;
  for (const facts of await port.waiting()) {
    const { candidate_id, candidate_sha256, baseline_sha256 } = facts;
    if (!isCard(facts) || book.byChange(candidate_id, candidate_sha256) !== undefined) continue;
    const n = book.next();
    const text = cardOf(`SIS-${n}`, facts, `${BRAND.command} evolve approve ${candidate_id}`);
    const change = { candidate_id, candidate_sha256, baseline_sha256 };
    await makeCard(desk, { n, approval_id: `change:${candidate_id}`, text, change });
  }
}

/**
 * The owner's command about a change card. The card number, the chat and the time are checked here, and then the present state of the change is
 * read from the kernel and compared with the card in full (ID, digest, base). Only then the answer is given. No answer here changes the change.
 */
export async function answerChange(
  port: ReviewPort | undefined,
  message: InboundMessage,
  command: Extract<Command, { kind: "diff" | "approve" | "reject" }>,
  entry: CardEntry,
  language: Language,
): Promise<string> {
  if (entry.change === undefined) throw new Error("ERR_CARD_BOOK: the card is not a change");
  // The chat comes before everything else: `diff` too would show another chat the lines of the change.
  if (entry.chat_id !== message.chat_id) return say("refused_foreign", language);
  if (port === undefined) return say("review_off", language);
  const { candidate_id, candidate_sha256, baseline_sha256 } = entry.change;
  const present = await port.present(candidate_id);
  if (present === null) return say("change_gone", language, { id: command.id });
  if (present.candidate_sha256 !== candidate_sha256 || present.baseline_sha256 !== baseline_sha256)
    return say("change_changed", language, { id: command.id });
  if (command.kind === "diff") {
    const view = await port.diff(candidate_id);
    if (view.kind === "not_shown")
      return say("change_not_shown", language, {
        id: command.id,
        why: say(`why_${view.why}`, language),
        command: `${BRAND.command} evolve show ${candidate_id}`,
      });
    const size = view.lines.reduce((total, line) => total + line.length, 0);
    if (view.lines.length > MAX_DIFF_LINES || size > MAX_DIFF_CHARS)
      return say("change_not_shown", language, {
        id: command.id,
        why: say("why_too_big", language),
        command: `${BRAND.command} evolve show ${candidate_id}`,
      });
    return [say("change_diff_head", language, { id: command.id }), ...view.lines].join("\n");
  }
  if (message.reply_to !== undefined) return say("refused_quote", language);
  if (isBeforeCard(message, entry)) return say("refused_before_card", language);
  if (present.status !== "awaiting_approval")
    return say("change_closed", language, { id: command.id });
  if (command.kind === "approve" && command.code !== codeOf(candidate_sha256)) {
    if (command.code === "") return say("refused_code", language);
    if (command.code.includes(" ")) return say("refused_more_words", language, { id: command.id });
    return say("change_code_wrong", language, { id: command.id });
  }
  if (command.kind === "reject" && command.reason.trim() === "")
    return say("change_reason_needed", language, { id: command.id });
  if (present.ring === "ring_1" || present.decides === "owner_merge")
    return say("change_owner_merges_reply", language, { id: command.id });
  // The device has no right to decide a change: the owner says it at the computer, with the command below.
  const verb = command.kind === "approve" ? "approve" : "reject";
  return say("change_at_computer", language, {
    id: command.id,
    command: `${BRAND.command} evolve ${verb} ${candidate_id}`,
  });
}

/**
 * The answer to `rollback <artifact>`: a device has no right to roll a version back, so the owner does it at the computer. `undo` takes a
 * change, not an artifact, so the answer says where the change is listed.
 */
export function rollbackAnswer(artifact: string, language: Language): string {
  return say("rollback_at_computer", language, {
    artifact,
    history: `${BRAND.command} history --changes`,
    command: `${BRAND.command} undo CHANGE`,
  });
}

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
