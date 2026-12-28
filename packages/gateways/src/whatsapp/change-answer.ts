/**
 * The owner's `diff`, `approve` and `reject` about a change of the harness (plan §13 function 3, Appendix B, decision D67).
 *
 * The number and the chat of the card, the time of the answer and the present state of the change are looked at here. A yes goes on only when
 * every line of exactly this version has come to this chat before it. Then the kernel decides, over the connection of the owner's device, with
 * the code of its own question: this layer says yes to nothing. The command that asks the kernel has the name of the message, so an answer that
 * the kernel has taken is told as taken, also when a stop came before the reply.
 */
import type { KernelClient } from "@harness/protocol";
import { messageKey } from "../core/inbound.ts";
import { lengthOf } from "../core/split.ts";
import type { InboundMessage } from "../core/types.ts";
import { type CardBook, type CardEntry, isBeforeCard, isSame, openQuestions } from "./approvals.ts";
import type { Command } from "./commands.ts";
import type { DeviceAct } from "./device.ts";
import { type BoundReply, boundReply, TRAITS } from "./outgoing.ts";
import { isDamage, maybeWrongCode, refusalOf, refusalText } from "./refusals.ts";
import { commandFor, type NotShown, type ReviewPort } from "./review.ts";
import { type Language, say } from "./words.ts";

/** The most lines that a message carries, and the most characters. More than this is looked at at the computer. */
export const MAX_DIFF_LINES = 40;
export const MAX_DIFF_CHARS = 3_000;

/**
 * Signs that a person does not see, or that change what they see: control and format signs, marks that turn the direction of a text, blanks that
 * are no space and no tab, letters that nobody has given a meaning, and the sign for a letter that could not be read. The one that makes a
 * picture colorful stays behind its picture. A digit is none, although Unicode counts it among the emoji.
 */
const UNSEEN = /(?![ \t]|(?<=\p{ExtPict})\ufe0f)[\p{C}\p{Z}\p{DI}\u2800\ufffd]/u;
/** It would end the block in which WhatsApp shows every sign of a line as it is. */
const FENCE = "```";

export type AnswerCommand = Extract<Command, { kind: "diff" | "approve" | "reject" }>;

/** What an answer to the card of a change needs. */
export interface ChangeDesk {
  /** The connection of the program itself, for reading. */
  readonly kernel: KernelClient;
  readonly book: CardBook;
  readonly port: ReviewPort | undefined;
  /** The connection of the owner's device, for deciding. */
  readonly act: DeviceAct;
}

/** One answer to a card of a change, with everything that it is about. */
interface Asked {
  readonly desk: ChangeDesk;
  readonly message: InboundMessage;
  /** When the message was written down on this computer. */
  readonly keptMs: number;
  readonly entry: CardEntry;
  readonly change: NonNullable<CardEntry["change"]>;
  readonly id: string;
  readonly language: Language;
}

export async function answerChange(
  desk: ChangeDesk,
  message: InboundMessage,
  keptMs: number,
  command: AnswerCommand,
  entry: CardEntry,
  language: Language,
): Promise<string | BoundReply> {
  const { change } = entry;
  if (change === undefined) throw new Error("ERR_CARD_BOOK: the card is not a change");
  // The chat comes before everything else: `diff` too would show another chat the lines of the change.
  if (entry.chat_id !== message.chat_id) return say("refused_foreign", language);
  const { port } = desk;
  if (port === undefined) return say("review_off", language);
  const id = `SIS-${entry.n}`;
  const asked: Asked = { desk, message, keptMs, entry, change, id, language };
  if (command.kind !== "diff") {
    if (message.reply_to !== undefined) return say("refused_quote", language);
    if (isBeforeCard(message, entry)) return say("refused_before_card", language);
    // This very message has asked the kernel before, and a stop came before its reply. Its command gets its first answer again.
    const { answer } = entry;
    if (answer?.message === messageKey(message))
      return decide(asked, command, answer.decision_revision);
  }
  try {
    return await answerOpen(asked, command, port);
  } catch (error) {
    if (!isDamage(error)) throw error;
    const act = command.kind === "diff" ? "approve" : command.kind;
    const values = { id, command: commandFor("show", change) };
    return refusalText(error.code, act, values, language);
  }
}

/** The answer, when the change is as its card says and still waits. */
async function answerOpen(
  asked: Asked,
  command: AnswerCommand,
  port: ReviewPort,
): Promise<string | BoundReply> {
  const { desk, entry, change, id, language } = asked;
  const present = await port.present(change.candidate_id);
  if (present === null) return say("change_gone", language, { id });
  if (!isSame(present, change)) return say("change_changed", language, { id });
  if (command.kind === "diff") return linesOf(asked, port, "change_diff_head");
  if (present.status !== "awaiting_approval") return say("change_closed", language, { id });
  const newest = desk.book.newestOf(change.candidate_id);
  if (newest !== undefined && newest.n !== entry.n)
    return say("change_old_card", language, { id, newer: `SIS-${newest.n}` });
  if (command.kind === "reject")
    return command.reason.trim() === ""
      ? say("change_reason_needed", language, { id })
      : decide(asked, command, 0);
  return approve(asked, command, port);
}

/** A yes, up to the moment in which the kernel is asked. */
async function approve(
  asked: Asked,
  command: Extract<AnswerCommand, { kind: "approve" }>,
  port: ReviewPort,
): Promise<string | BoundReply> {
  const { desk, message, keptMs, entry, change, id, language } = asked;
  const values = { id, command: commandFor("approve", change) };
  if (entry.why === "core") return say("change_owner_merges_reply", language, values);
  if (entry.why === "rights") return say("change_rights", language, values);
  // A card from before the kernel had a question for it has no `why`, and no code of the kernel either.
  if (entry.why !== undefined || entry.approval_id.startsWith("change:"))
    return say("change_at_computer", language, values);
  if (command.code === "") return say("refused_code", language);
  if (command.code.includes(" ")) return say("refused_more_words", language, { id });
  // A message that was answered with the lines came before them, also when it is handled again after a stop. It is no yes to them.
  const gotLines = entry.lines?.some(({ to }) => to === messageKey(message)) === true;
  if (gotLines || !desk.book.hadShown(change, message, keptMs)) {
    const lines = await linesOf(asked, port, "change_lines_first");
    if (typeof lines !== "string") return lines;
    return `${lines} ${say("change_at_computer", language, values)}`;
  }
  const question = await questionOf(asked);
  if (question === undefined) return say("change_question_over", language, { id });
  return decide(asked, command, question.approval.decision_revision);
}

/** The question of the card, when it is still open. */
const questionOf = async ({ desk, entry }: Asked) =>
  (await openQuestions(desk.kernel)).find(
    ({ approval }) => approval.approval_id === entry.approval_id,
  );

/**
 * Every line of the change, in one message and in a block in which WhatsApp changes no sign of them. Or the sentence that sends to the computer:
 * a part of the lines, or a line with something in it that a person does not see, is never shown as if it were everything.
 */
async function linesOf(
  { desk, message, entry, change, id, language }: Asked,
  port: ReviewPort,
  head: "change_diff_head" | "change_lines_first",
): Promise<string | BoundReply> {
  const notShown = (why: NotShown): string =>
    say("change_not_shown", language, {
      id,
      why: say(`why_${why}`, language),
      command: commandFor("show", change),
    });
  const view = await port.diff(change.candidate_id);
  if (view.kind === "not_shown") return notShown(view.why);
  if (!isSame(view.version, change)) return say("change_changed", language, { id });
  const { lines } = view;
  if (lines.length === 0 || lines.some((line) => UNSEEN.test(line) || line.includes(FENCE)))
    return notShown("hidden");
  const text = [say(head, language, { id }), FENCE, ...lines, FENCE].join("\n");
  if (lines.length > MAX_DIFF_LINES || lengthOf(text, TRAITS.counts) > MAX_DIFF_CHARS)
    return notShown("too_big");
  // The kernel takes stored secrets out of each reply. Lines in which it finds one are not all there any more.
  const { text: clean } = await desk.kernel.call("trust.redact", { text });
  if (clean !== text) return notShown("secret");
  const reply = boundReply(message, text);
  desk.book.shows(entry.n, { key: reply.key, to: messageKey(message) });
  return reply;
}

/** The kernel decides now. Whatever it says is what the owner hears. */
async function decide(
  asked: Asked,
  command: Extract<AnswerCommand, { kind: "approve" | "reject" }>,
  decision_revision: number,
): Promise<string> {
  const { desk, message, entry, change, id, language } = asked;
  const name = messageKey(message);
  desk.book.asked(entry.n, { message: name, decision_revision });
  const command_id = `whatsapp-answer-${name}`;
  const isYes = command.kind === "approve";
  try {
    if (isYes)
      await desk.act("trust.approval_resolve", {
        command_id,
        approval_id: entry.approval_id,
        decision: "approved",
        decided_by_surface: "whatsapp",
        decision_revision,
        // The time of the message: the same command has the same words when it is said again.
        decided_utc: new Date(message.received_at).toISOString(),
        short_code: command.code,
      });
    else
      await desk.act("promotion.reject", {
        command_id,
        candidate_id: change.candidate_id,
        reason: command.reason.replace(/[\p{Cc}\p{Cf}]/gu, "").trim(),
      });
    return say(isYes ? "change_approved" : "change_rejected", language, { id });
  } catch (error) {
    const refusal = refusalOf(error);
    if (isYes && maybeWrongCode(refusal)) {
      const question = await questionOf(asked);
      if (question !== undefined && question.short_code !== command.code)
        return say("change_code_wrong", language, { id });
    }
    const values = { id, command: commandFor(command.kind, change) };
    return refusalText(refusal, command.kind, values, language);
  }
}
