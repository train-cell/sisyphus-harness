/**
 * The cards of the kernel's questions, and the owner's answers to them from WhatsApp (plan Appendix B, §13 function 3, M6.4 brief).
 *
 * A card is sent once, with a number that the owner reads (`SIS-42`) and the short code of the question. The number is kept in a book in the
 * plugin's folder, with the chat that the card went to and the time it went out. An answer is refused here when it cannot be the owner's
 * answer to that card. Every other check, and the decision itself, is the kernel's: this layer passes the full answer on and says yes to
 * nothing. A short code alone is never enough.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Clock } from "@harness/cron";
import { BRAND, type KernelClient, KernelError } from "@harness/protocol";
import { REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import { enqueueReply, replyKey } from "../core/outbox.ts";
import type { InboundMessage } from "../core/types.ts";
import { type Command, cardNumber } from "./commands.ts";
import { inside } from "./paths.ts";
import { type Language, say } from "./words.ts";

export interface CardEntry {
  /** The number that the owner reads: `SIS-n`. */
  readonly n: number;
  /** The question's approval; for a change card `change:<candidate_id>`, which no kernel question has. */
  readonly approval_id: string;
  readonly chat_id: string;
  /** When the card was made, in milliseconds since 1970 on the clock of the program. */
  readonly sent_ms: number;
  /** For a card of a change that waits: the change in full, as the card showed it (ID, digest and base). */
  readonly change?: {
    readonly candidate_id: string;
    readonly candidate_sha256: string;
    readonly baseline_sha256: string | null;
  };
}

/** The cards that were sent, in the order of their numbers. The file has the mode 0600, and it is written as a whole. */
export class CardBook {
  readonly #file: string;
  #entries: CardEntry[];
  /** The wrong codes per question, in this program: a restart starts the count again. */
  readonly #wrong = new Map<string, number>();

  private constructor(file: string, entries: CardEntry[]) {
    this.#file = file;
    this.#entries = entries;
  }

  /** The book of an app home, read from its file. A missing file is an empty book. */
  static open(appHome: string): CardBook {
    const file = inside(appHome, "cards.json");
    if (!existsSync(file)) return new CardBook(file, []);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(parsed)) throw new Error("ERR_CARD_BOOK: the book of cards is not a list");
    return new CardBook(file, parsed as CardEntry[]);
  }

  /** The number that the next card gets. */
  next(): number {
    return this.#entries.reduce((most, entry) => Math.max(most, entry.n), 0) + 1;
  }

  byNumber(n: number): CardEntry | undefined {
    return this.#entries.find((entry) => entry.n === n);
  }

  byApproval(approvalId: string): CardEntry | undefined {
    return this.#entries.find((entry) => entry.approval_id === approvalId);
  }

  /** The card of a change, as it was made for this digest. */
  byChange(candidateId: string, candidateSha256: string): CardEntry | undefined {
    return this.#entries.find(
      (entry) =>
        entry.change?.candidate_id === candidateId &&
        entry.change.candidate_sha256 === candidateSha256,
    );
  }

  /** Counts a wrong code on a question, and gives the count of wrong codes so far. */
  wrongTry(approvalId: string): number {
    const tries = (this.#wrong.get(approvalId) ?? 0) + 1;
    this.#wrong.set(approvalId, tries);
    return tries;
  }

  /** Writes a card down. The file is replaced as a whole, so a stop leaves the old book or the new one. */
  add(entry: CardEntry): void {
    this.#entries = [...this.#entries, entry];
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.#entries), { mode: 0o600 });
    renameSync(temporary, this.#file);
  }
}

/** A question of the kernel, as `trust.approval_list` gives it. */
export interface OpenQuestion {
  readonly approval: {
    readonly approval_id: string;
    readonly summary: string;
    readonly expires_at_utc: string;
    readonly decision_revision: number;
  };
  readonly short_code: string;
}

/** The questions that wait for a person now, as the kernel lists them. */
export async function openQuestions(kernel: KernelClient): Promise<OpenQuestion[]> {
  const reply = (await kernel.call("trust.approval_list", {})) as unknown as {
    questions: OpenQuestion[];
    tampered?: boolean;
    fault?: unknown;
  };
  if (reply.tampered === true || (reply.fault !== undefined && reply.fault !== null))
    throw new GatewayError(
      "ERR_APPROVALS_UNREADABLE",
      "the kernel reports its questions as tampered or faulty",
    );
  return reply.questions;
}

/**
 * Sends a card for each question that has none yet, to the owner's chat. A card is a reply in the outbox under a key of its question, so
 * a card that is written twice is sent once. Returns how many cards were made.
 */
export async function sendNewCards(
  kernel: KernelClient,
  book: CardBook,
  ownerChat: string,
  channel: string,
  clock: Clock,
  viaDevice: boolean,
): Promise<number> {
  let made = 0;
  for (const question of await openQuestions(kernel)) {
    const { approval_id } = question.approval;
    if (book.byApproval(approval_id) !== undefined) continue;
    const n = book.next();
    // A card says how to answer it: from WhatsApp when the device is paired, else at the computer with the command.
    const fields = {
      id: `SIS-${n}`,
      summary: question.approval.summary,
      code: question.short_code,
    };
    const text = viaDevice
      ? say("card", "both", fields)
      : say("card_at_computer", "both", {
          ...fields,
          command: `${BRAND.command} approve ${question.short_code}`,
        });
    const { text: clean } = await kernel.call("trust.redact", { text });
    await enqueueReply(
      kernel,
      {
        channel,
        chat_id: ownerChat,
        parts: [`${REPLY_PREFIX}${clean}`],
        idempotency_key: replyKey(`card-${approval_id}`),
      },
      clock,
    );
    book.add({ n, approval_id, chat_id: ownerChat, sent_ms: clock.now().getTime() });
    made += 1;
  }
  return made;
}

const timeOf = (text: string): number => Date.parse(text);

/**
 * The owner's answer to a card, as far as this layer can judge it: the number and the chat of the card, the time of the answer against the
 * time of the card, and the code. Then the kernel is asked, with the full answer. Whatever it says is what the owner hears.
 */
export async function answerCard(
  kernel: KernelClient,
  book: CardBook,
  message: InboundMessage,
  command: Extract<Command, { kind: "diff" | "approve" | "reject" }>,
  language: Language,
  clock: Clock,
  resolve: (params: Record<string, unknown>) => Promise<unknown>,
): Promise<string> {
  const number = cardNumber(command.id);
  const entry = number === undefined ? undefined : book.byNumber(Number(number));
  if (entry === undefined) return say("refused_unknown", language);
  const question = (await openQuestions(kernel)).find(
    (open) => open.approval.approval_id === entry.approval_id,
  );
  if (question === undefined) return say("refused_closed", language);
  if (command.kind === "diff") {
    return say("diff_line", language, {
      id: command.id,
      summary: question.approval.summary,
      expires: question.approval.expires_at_utc,
    });
  }
  if (entry.chat_id !== message.chat_id) return say("refused_foreign", language);
  if (message.reply_to !== undefined && (command.kind === "approve" || command.kind === "reject"))
    return say("refused_quote", language);
  if (timeOf(message.received_at) < entry.sent_ms) return say("refused_before_card", language);
  if (command.kind === "approve" && command.code !== question.short_code) {
    if (command.code === "") return say("refused_code", language);
    return say("refused_code_tries", language, {
      tries: String(book.wrongTry(question.approval.approval_id)),
    });
  }
  const approve = command.kind === "approve";
  try {
    // The kernel decides. The caller names the device that answers; the kernel refuses any device that the owner did not let act.
    await resolve({
      approval_id: entry.approval_id,
      decision: approve ? "approved" : "denied",
      decided_by_surface: "whatsapp",
      decision_revision: question.approval.decision_revision,
      decided_utc: clock.now().toISOString(),
      ...(approve ? { short_code: command.code } : {}),
    });
    return say(approve ? "approval_allowed" : "approval_rejected", language);
  } catch (error) {
    if (error instanceof GatewayError && error.code === "ERR_DEVICE_UNAVAILABLE")
      return say("answer_at_computer", language, {
        command: `${BRAND.command} approve ${question.short_code}`,
      });
    if (error instanceof KernelError)
      return say("approval_kernel_refused", language, { reason: error.code });
    throw error;
  }
}
