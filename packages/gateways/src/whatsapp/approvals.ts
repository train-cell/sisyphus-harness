/**
 * The cards of the kernel's questions, and the owner's answers to them from WhatsApp (plan Appendix B, §13 function 3, M6.4 brief).
 *
 * A card is sent once, with a number that the owner reads (`SIS-42`) and the short code of the question. The number is kept in a book in the
 * plugin's folder, with the chat that the card went to and the time it went out. An answer is refused here when it cannot be the owner's
 * answer to that card. Every other check, and the decision itself, is the kernel's: this layer passes the full answer on and says yes to
 * nothing. A short code alone is never enough.
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Clock } from "@harness/cron";
import {
  type ApprovalQuestion,
  askedChange,
  askedFiles,
  BRAND,
  isWorkingJob,
  type KernelClient,
  KernelError,
} from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { messageKey } from "../core/inbound.ts";
import { replyKey } from "../core/outbox.ts";
import { replyOnce } from "../core/reply.ts";
import type { ChannelTraits, InboundMessage } from "../core/types.ts";
import { type Command, cardNumber } from "./commands.ts";
import { isObject, KeptFile } from "./kept.ts";
import { localTimeOf } from "./morning.ts";
import { OwnerFileError, readPlain } from "./owner-only.ts";
import { inside } from "./paths.ts";
import { isRefusal } from "./refusals.ts";
import { type Language, say } from "./words.ts";

/** A change that waits, in full: its ID, its version by its digest, and the version that it starts from. */
export interface ChangeVersion {
  readonly candidate_id: string;
  readonly candidate_sha256: string;
  readonly baseline_sha256: string | null;
}

/**
 * Why the yes to a change is said at the computer: no device of the owner answers here, the change is one of the core, it asks for new rights,
 * or the kernel gives no question about it.
 */
export type AtComputer = "no_device" | "core" | "rights" | "refused";

export interface CardEntry {
  /** The number that the owner reads: `SIS-n`. */
  readonly n: number;
  /** The question's approval. The card of a change that has no question has `change:<candidate_id>`, which no question of the kernel has. */
  readonly approval_id: string;
  readonly chat_id: string;
  /** When the card was made, in milliseconds since 1970 on the clock of the program. */
  readonly sent_ms: number;
  /** The words of a card that is not known to be in the outbox yet. */
  readonly text?: string;
  /** How many wrong codes have come for it. */
  readonly tries?: number;
  /** The last answer that the kernel was asked with: the message that gave it, and the revision of the question at that time. */
  readonly answer?: { readonly message: string; readonly decision_revision: number };
  /** For a card of a change that waits: the change as the card showed it. */
  readonly change?: ChangeVersion;
  /** For a card of a change whose yes is said at the computer. */
  readonly why?: AtComputer;
  /** The replies with every line of the change that were written for this card. */
  readonly lines?: readonly ShownLines[];
}

/** One reply with every line of a change: its key, the message that it answers, and since when the channel has it. */
export interface ShownLines {
  readonly key: string;
  readonly to: string;
  readonly arrived_ms?: number;
}

function entriesOf(value: unknown): readonly CardEntry[] | undefined {
  const isEntry = (one: unknown): boolean =>
    isObject(one) &&
    Number.isInteger(one.n) &&
    typeof one.approval_id === "string" &&
    typeof one.chat_id === "string" &&
    typeof one.sent_ms === "number" &&
    (one.answer === undefined ||
      (isObject(one.answer) &&
        typeof one.answer.message === "string" &&
        typeof one.answer.decision_revision === "number")) &&
    (one.change === undefined || isObject(one.change)) &&
    (one.lines === undefined || (Array.isArray(one.lines) && one.lines.every(isObject)));
  return Array.isArray(value) && value.every(isEntry) ? (value as readonly CardEntry[]) : undefined;
}

const BOOK = "cards.json";

/** The highest number in what is left of a damaged book: a number that the owner has seen may not name another question. */
function highestIn(file: string): number {
  let text: string | null;
  try {
    text = readPlain(file, 16 * 1024 * 1024);
  } catch (error) {
    // intentionally ignored: a folder or a pipe in the place of the book has no numbers to read.
    if (!(error instanceof OwnerFileError)) throw error;
    return 0;
  }
  const numbers = [...(text ?? "").matchAll(/"n":(\d{1,9})/gu)].map((found) => Number(found[1]));
  return numbers.reduce((most, n) => Math.max(most, n), 0);
}

/**
 * The cards, in the order of their numbers. A card is written here before it goes out, with its words, so that a stop at any moment finds the
 * same card with the same number again.
 */
export class CardBook {
  readonly #kept: KeptFile<readonly CardEntry[]>;
  readonly #folder: string;

  private constructor(file: string) {
    this.#folder = dirname(file);
    this.#kept = new KeptFile<readonly CardEntry[]>(file, entriesOf, []);
  }

  /** The book of an app home. A missing file is an empty book, and a damaged one is put beside: each open question then gets a new card. */
  static open(appHome: string): CardBook {
    return new CardBook(inside(appHome, BOOK));
  }

  #entries(): readonly CardEntry[] {
    return this.#kept.read();
  }

  /** The number that the next card gets. A damaged book lies beside, and its numbers were seen too, also when the program started again since. */
  next(): number {
    const most = this.#entries().reduce((highest, entry) => Math.max(highest, entry.n), 0);
    const beside = readdirSync(this.#folder)
      .filter((name) => name.startsWith(`${BOOK}.damaged-`))
      .map((name) => highestIn(join(this.#folder, name)));
    return Math.max(most, ...beside) + 1;
  }

  byNumber(n: number): CardEntry | undefined {
    return this.#entries().find((entry) => entry.n === n);
  }

  byApproval(approvalId: string): CardEntry | undefined {
    return this.#entries().find((entry) => entry.approval_id === approvalId);
  }

  /** The cards of one version of a change, the oldest first. */
  ofChange(version: ChangeVersion): readonly CardEntry[] {
    return this.#entries().filter(({ change }) => change !== undefined && isSame(change, version));
  }

  /** The newest card of a change, whatever its version. */
  newestOf(candidateId: string): CardEntry | undefined {
    return this.#entries().findLast(({ change }) => change?.candidate_id === candidateId);
  }

  /** Whether every line of this version had come to the chat of this message before it. */
  hadShown(version: ChangeVersion, message: InboundMessage, keptMs: number): boolean {
    return this.ofChange(version).some(
      ({ chat_id, lines = [] }) =>
        chat_id === message.chat_id &&
        lines.some(({ arrived_ms }) => isAfter(message, keptMs, arrived_ms)),
    );
  }

  /** Writes down that this reply has every line of the change of the card. */
  shows(n: number, reply: Pick<ShownLines, "key" | "to">): void {
    if (this.byNumber(n)?.lines?.some(({ key }) => key === reply.key) === true) return;
    this.#change(n, (entry) => ({ ...entry, lines: [...(entry.lines ?? []), reply] }));
  }

  /** The channel has the reply with this key, and `now_ms` is when this computer has heard it. */
  arrived(key: string, now_ms: number): void {
    const isNews = (one: ShownLines): boolean => one.key === key && one.arrived_ms === undefined;
    const card = this.#entries().find(({ lines = [] }) => lines.some(isNews));
    if (card === undefined) return;
    this.#change(card.n, ({ lines = [], ...entry }) => ({
      ...entry,
      lines: lines.map((one) => (isNews(one) ? { ...one, arrived_ms: now_ms } : one)),
    }));
  }

  /** The cards whose words may not be in the outbox yet. */
  unsent(): readonly CardEntry[] {
    return this.#entries().filter((entry) => entry.text !== undefined);
  }

  /** Counts a wrong code on a question, and gives the count of wrong codes so far. */
  wrongTry(n: number): number {
    this.#change(n, (entry) => ({ ...entry, tries: (entry.tries ?? 0) + 1 }));
    return this.byNumber(n)?.tries ?? 1;
  }

  /** Writes down that the kernel is asked now with the answer of this message. */
  asked(n: number, answer: NonNullable<CardEntry["answer"]>): void {
    this.#change(n, (entry) => ({ ...entry, answer }));
  }

  add(entry: CardEntry): void {
    this.#kept.change((entries) => [...entries, entry]);
  }

  /** The words of the card are in the outbox. */
  sent(n: number): void {
    this.#change(n, ({ text: _, ...entry }) => entry);
  }

  #change(n: number, step: (entry: CardEntry) => CardEntry): void {
    this.#kept.change((entries) => entries.map((entry) => (entry.n === n ? step(entry) : entry)));
  }
}

/** Whether both name the same version of the same change, from the same version before it. */
export const isSame = (one: ChangeVersion, other: ChangeVersion): boolean =>
  one.candidate_id === other.candidate_id &&
  one.candidate_sha256 === other.candidate_sha256 &&
  one.baseline_sha256 === other.baseline_sha256;

/** Where the cards are made, and for whom. */
export interface CardDesk {
  readonly kernel: KernelClient;
  readonly book: CardBook;
  readonly ownerChat: string;
  readonly channel: string;
  readonly traits: ChannelTraits;
  readonly clock: Clock;
}

/** Puts a card into the outbox and says so in the book. The number is in the key, so that a card is sent once and a new number is a new card. */
async function send({ kernel, book, channel, traits, clock }: CardDesk, card: CardEntry) {
  const { n, approval_id, chat_id, change, text = "" } = card;
  // The names of the question and of the change are not ours, and a key takes only some signs and only so many: their digest stands for them.
  const about = JSON.stringify([approval_id, change?.candidate_sha256 ?? null]);
  const digest = createHash("sha256").update(about).digest("hex").slice(0, 32);
  const key = replyKey(`card-${n}-${digest}`);
  await replyOnce(kernel, { channel, chat_id, text, key }, traits, clock);
  book.sent(n);
}

/** Sends the cards that a stop has left between the book and the outbox. */
export async function finishCards(desk: CardDesk): Promise<void> {
  for (const card of desk.book.unsent()) await send(desk, card);
}

/** Makes one card: first a line in the book, then the words in the outbox. */
export async function makeCard(
  desk: CardDesk,
  card: Pick<CardEntry, "n" | "approval_id" | "text" | "change" | "why">,
): Promise<void> {
  const entry = { ...card, chat_id: desk.ownerChat, sent_ms: desk.clock.now().getTime() };
  desk.book.add(entry);
  await send(desk, entry);
}

/** The questions that wait for a person now, as the kernel lists them. One that was changed after it was asked is not among them. */
export async function openQuestions(kernel: KernelClient): Promise<readonly ApprovalQuestion[]> {
  const { questions, fault } = await kernel.call("trust.approval_list", {});
  if (fault !== null)
    throw new GatewayError("ERR_APPROVALS_UNREADABLE", "the kernel cannot read its questions");
  return questions;
}

/** The kernel's words about a command: where it runs, then the command, which can be cut. The names are written in quotes. */
const IN_QUOTES = String.raw`"(?:[^"\\]|\\.)*"`;
const RUN = new RegExp(
  `^(?:Run|Start a job of up to (\\d+) h) in (${IN_QUOTES})(?:, folder (${IN_QUOTES}))?: `,
  "u",
);
const CUT = / … and (\d+) more characters$/u;
/** Its words about files: the project, the tool that writes, then the names with their counts, and what is not shown of the lines. */
const FILES = new RegExp(
  `^(?:Change in (${IN_QUOTES}) with ([\\w.:-]+)|Read in (${IN_QUOTES})): `,
  "u",
);
const ABOUT_LINES: readonly (readonly [RegExp, string])[] = [
  [/ and (\d+) more(?=\.|$)/u, " και άλλα $1"],
  [/\. (\d+) of these lines (?:is|are) not shown/u, ". Γραμμές που δεν φαίνονται: $1"],
  [/\. (\d+) of the shown lines (?:is|are) not whole/u, ". Γραμμές που δεν είναι ολόκληρες: $1"],
];

/**
 * What a question is about, in the language of the reader. The kernel says it in English. Only its own words are said in Greek here: the
 * names and the command are never changed, and a text that is not in the kernel's form stays as it is.
 */
export function summaryIn(language: Exclude<Language, "both">, summary: string): string {
  if (language === "en") return summary;
  const files = FILES.exec(summary);
  if (files !== null) return filesIn(files, summary);
  const [opening, hours, project = "", folder] = RUN.exec(summary) ?? [];
  if (opening === undefined) return summary;
  const begin =
    hours === undefined ? "Εκτέλεση" : `Εργασία έως ${hours} ${hours === "1" ? "ώρα" : "ώρες"}`;
  const place = folder === undefined ? project : `${project}, φάκελος ${folder}`;
  const command = summary.slice(opening.length).replace(CUT, " … και χαρακτήρες ακόμα: $1");
  return `${begin} στο ${place}: ${command}`;
}

function filesIn([opening, changed, tool, read]: RegExpExecArray, summary: string): string {
  // The names of files stand in quotes, and nothing inside of them is a word of the kernel.
  const parts = summary.slice(opening.length).split(new RegExp(`(${IN_QUOTES})`, "u"));
  const names = parts.map((part, at) =>
    at % 2 === 1
      ? part
      : ABOUT_LINES.reduce((text, [from, to]) => text.replace(from, to), part)
          .replace("(new", "(νέο")
          .replace("its lines are not shown", "οι γραμμές του δεν φαίνονται"),
  );
  const begin = read === undefined ? `Αλλαγή στο ${changed} με ${tool}` : `Ανάγνωση στο ${read}`;
  return `${begin}: ${names.join("")}`;
}

/** Whether a yes needs more than this chat shows: the whole text of a job that works, or the lines of a change of files. */
const isForComputer = (approval: ApprovalQuestion["approval"]): boolean =>
  isWorkingJob(approval) || askedFiles(approval) !== null;

/** A sentence that has the summary of a question in it. */
const sayAbout = (
  key: "card" | "card_at_computer" | "diff_line",
  language: Language,
  summary: string,
  values: Readonly<Record<string, string>>,
): string =>
  language === "both"
    ? `${sayAbout(key, "el", summary, values)}\n${sayAbout(key, "en", summary, values)}`
    : say(key, language, { ...values, summary: summaryIn(language, summary) });

/**
 * The words of the card with this number: what is asked, and how it is answered. From WhatsApp when the kernel takes the answer of this device, the
 * one that answers here, else at the computer with the command. The kernel takes it from no device for what leaves this computer. The card of a job
 * that works goes to the computer always, because it shows only the beginning of what the job does. So does a change of files, whose lines are not
 * here.
 */
export function cardText(
  { approval, short_code: code, owner_devices }: ApprovalQuestion,
  n: number,
  device: string | null,
  language: Language,
): string {
  const id = `SIS-${n}`;
  return device !== null && owner_devices.includes(device) && !isForComputer(approval)
    ? sayAbout("card", language, approval.summary, { id, code })
    : sayAbout("card_at_computer", language, approval.summary, {
        id,
        command: `${BRAND.command} approve ${code}`,
      });
}

/**
 * Sends a card for each question that has none yet, to the owner's chat. A change of the harness has a card of its own (`change-cards.ts`).
 * `device` is the device of the owner that answers here, or null.
 */
export async function sendNewCards(desk: CardDesk, device: string | null): Promise<void> {
  const { kernel, book } = desk;
  for (const question of await openQuestions(kernel)) {
    const { approval_id } = question.approval;
    if (askedChange(question.approval) !== null || book.byApproval(approval_id) !== undefined)
      continue;
    const n = book.next();
    await makeCard(desk, { n, approval_id, text: cardText(question, n, device, "both") });
  }
}

/** The questions of runs that wait in this chat with a card, as their cards say them. A change of the harness holds no run up, so it is not one. */
export async function openCards(
  { kernel, book }: Pick<CardDesk, "kernel" | "book">,
  chatId: string,
  device: string | null,
  language: Language,
): Promise<readonly { readonly n: number; readonly text: string }[]> {
  return (await openQuestions(kernel)).flatMap((question) => {
    const card = book.byApproval(question.approval.approval_id);
    return card === undefined || card.chat_id !== chatId || card.change !== undefined
      ? []
      : [{ n: card.n, text: cardText(question, card.n, device, language) }];
  });
}

const timeOf = (text: string): number => Date.parse(text);

/** So much the clock of the phone's message (the server's, in whole seconds) and the clock of this computer may differ. */
const CLOCK_ROOM_MS = 2 * 60_000;

/** Whether a message is older than the card that it answers. The code of the card, which nobody knows before it, stands behind this check. */
export const isBeforeCard = (message: InboundMessage, card: CardEntry): boolean =>
  timeOf(message.received_at) < card.sent_ms - CLOCK_ROOM_MS;

/**
 * Whether a message came after something that had come to its chat. A message can wait here for its turn, so the moment in which it was written
 * down counts, and not the one in which it is read. One that the phone sent long before, while nobody listened here, came before it too.
 */
export const isAfter = (
  message: InboundMessage,
  keptMs: number,
  arrivedMs: number | undefined,
): boolean =>
  arrivedMs !== undefined &&
  keptMs >= arrivedMs &&
  timeOf(message.received_at) >= arrivedMs - CLOCK_ROOM_MS;

/**
 * The owner's answer to a card, as far as this layer can judge it: the number and the chat of the card, the time of the answer against the
 * time of the card, and the code. Then the kernel is asked, with the full answer. Whatever it says is what the owner hears.
 *
 * A stop can come after the kernel has decided and before the owner has heard it. The same message is then handled again, and its question is
 * closed. So the command that asks the kernel has the name of the message, and the book says that this message has asked: the kernel gives
 * its first answer to the same command again, and decides nothing twice. Any other message about a closed question is too late.
 */
export async function answerCard(
  kernel: KernelClient,
  book: CardBook,
  message: InboundMessage,
  command: Extract<Command, { kind: "diff" | "approve" | "reject" }>,
  language: Language,
  { zone }: { readonly zone: string },
  resolve: (params: Record<string, unknown>) => Promise<unknown>,
): Promise<string> {
  const number = cardNumber(command.id);
  const entry = number === undefined ? undefined : book.byNumber(Number(number));
  if (entry === undefined) return say("refused_unknown", language);
  // The chat comes before everything else: `diff` too would tell another chat what the question is about.
  if (entry.chat_id !== message.chat_id) return say("refused_foreign", language);
  const question = (await openQuestions(kernel)).find(
    (open) => open.approval.approval_id === entry.approval_id,
  );
  const name = messageKey(message);
  const before = entry.answer?.message === name ? entry.answer : undefined;
  if (command.kind === "diff") {
    if (question === undefined) return say("refused_closed", language);
    return sayAbout("diff_line", language, question.approval.summary, {
      id: command.id,
      expires: localTimeOf(timeOf(question.approval.expires_at_utc), zone),
    });
  }
  const decision_revision = before?.decision_revision ?? question?.approval.decision_revision;
  if (decision_revision === undefined) return say("refused_closed", language);
  if (message.reply_to !== undefined) return say("refused_quote", language);
  if (isBeforeCard(message, entry)) return say("refused_before_card", language);
  const approve = command.kind === "approve";
  if (approve && command.code === "") return say("refused_code", language);
  if (approve && command.code.includes(" "))
    return say("refused_more_words", language, { id: command.id });
  // Nobody has read the lines here. A no needs none of them.
  if (approve && question !== undefined && askedFiles(question.approval) !== null)
    return say("answer_at_computer", language, {
      command: `${BRAND.command} approve ${question.short_code}`,
    });
  book.asked(entry.n, { message: name, decision_revision });
  try {
    // The kernel decides, also about a wrong code: it counts them, and after five it takes no code of this device for fifteen minutes. The
    // caller names the device that answers; the kernel refuses any device that the owner did not let act.
    await resolve({
      command_id: `whatsapp-answer-${name}`,
      approval_id: entry.approval_id,
      decision: approve ? "approved" : "denied",
      decided_by_surface: "whatsapp",
      decision_revision,
      // The time of the message: the same command has the same words when it is said again.
      decided_utc: new Date(timeOf(message.received_at)).toISOString(),
      ...(approve ? { short_code: command.code } : {}),
    });
    return say(approve ? "approval_allowed" : "approval_rejected", language);
  } catch (error) {
    // Without a word of the kernel nobody knows what it has decided, now or before a stop. Nothing is said, and the message is handled again.
    if (error instanceof KernelError && !isRefusal(error)) throw error;
    // The question was closed by somebody else since this message asked for the first time.
    if (question === undefined && (error instanceof GatewayError || error instanceof KernelError))
      return say("refused_closed", language);
    if (error instanceof GatewayError && error.code === "ERR_DEVICE_UNAVAILABLE")
      return say("answer_at_computer", language, {
        command: `${BRAND.command} approve ${question?.short_code ?? ""}`,
      });
    if (!(error instanceof KernelError)) throw error;
    if (error.code === "ERR_TOO_MANY_TRIES") return say("refused_too_many_codes", language);
    if (approve && command.code !== question?.short_code) {
      // The same message, handled again after a stop, is one try.
      const tries = before === undefined ? book.wrongTry(entry.n) : (entry.tries ?? 1);
      return say("refused_code_tries", language, { tries: String(tries) });
    }
    return say("approval_kernel_refused", language);
  }
}
