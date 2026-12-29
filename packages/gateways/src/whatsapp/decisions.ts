/**
 * What the owner decides from the chat (plan §13 function 3, Appendix B, decisions D49 and D67): the answers to the cards of the kernel's
 * questions and of the changes that wait, and taking a change back. The channel gives the messages here and sends what this file answers. Every
 * decision is the kernel's, over the connection of the owner's device.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import type { GatewayEvent } from "../core/gateway.ts";
import type { ChannelTraits, InboundMessage } from "../core/types.ts";
import {
  answerCard,
  CardBook,
  type CardDesk,
  finishCards,
  openCards,
  sendNewCards,
} from "./approvals.ts";
import { type AnswerCommand, answerChange } from "./change-answer.ts";
import { sendNewChangeCards } from "./change-cards.ts";
import { cardNumber, foldWord } from "./commands.ts";
import { actingDevice, asDevice, type DeviceAct, storedId } from "./device.ts";
import { type BoundReply, replyKeyOf } from "./outgoing.ts";
import { askOf } from "./reminders.ts";
import type { ReviewPort } from "./review.ts";
import {
  UndoBook,
  type UndoDesk,
  undoAnswer,
  undoAsked,
  undoSpoken,
  waitsForWord,
} from "./undo.ts";
import { type Language, say } from "./words.ts";

export interface DecisionOptions {
  readonly kernel: KernelClient;
  readonly appHome: string;
  readonly channel: string;
  readonly ownerChat: string;
  readonly traits: ChannelTraits;
  readonly clock: Clock;
  readonly zone: string;
  readonly review: ReviewPort | undefined;
  readonly note: (event: GatewayEvent) => void;
}

/** Whether a text is a yes or a no and nothing else. The reminders know the same yes. */
function wordOf(text: string): "yes" | "no" | undefined {
  if (askOf(text)?.kind === "yes") return "yes";
  return ["no", "οχι"].includes(foldWord(text.trim())) ? "no" : undefined;
}

/** The words with which people begin a yes or a no, folded. */
const SHORT_WORDS: ReadonlySet<string> = new Set(
  [
    ...["ναι", "ν", "οκ", "εντάξει", "έγκρινε", "ενέκρινε", "όχι", "απόρριψε", "απέρριψε"],
    ...["yes", "y", "ok", "okay", "approve", "no", "n", "reject"],
  ].map(foldWord),
);
/** A longer text says more than a yes: it is a task that begins with one. */
const MOST_WORDS = 4;

/** Whether a text is a short yes or no, or has no word at all, like a thumb. */
function isShortWord(text: string): boolean {
  const words = foldWord(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length <= MOST_WORDS && (words.length === 0 || SHORT_WORDS.has(words[0] ?? ""));
}

/** The number of the card that stands among the first two words of a text. */
function namedCard(text: string): number | undefined {
  const words = text.trim().split(/\s+/u).slice(0, 2);
  const [number] = words.flatMap((word) => cardNumber(word.replace(/[^\p{L}\p{N}]+$/u, "")) ?? []);
  return number === undefined ? undefined : Number(number);
}

export class Decisions {
  readonly #options: DecisionOptions;
  readonly #desk: CardDesk;
  readonly #undo: UndoBook;

  constructor(options: DecisionOptions) {
    this.#options = options;
    const { kernel, appHome, channel, ownerChat, traits, clock } = options;
    this.#desk = { kernel, book: CardBook.open(appHome), ownerChat, channel, traits, clock };
    this.#undo = UndoBook.open(appHome);
  }

  /** Sends the cards that are missing, for the questions that are open and the changes that wait. */
  async sendCards(): Promise<void> {
    const { kernel, appHome, review } = this.#options;
    await finishCards(this.#desk);
    await sendNewCards(this.#desk, storedId(appHome));
    if (review !== undefined)
      await sendNewChangeCards(this.#desk, review, await actingDevice(kernel, appHome));
  }

  /** The answer to `diff`, `approve` or `reject`. A number that names a change is answered from the change, any other card from its question. */
  answer(
    message: InboundMessage,
    keptMs: number,
    command: AnswerCommand,
    language: Language,
  ): Promise<string | BoundReply> {
    const { kernel, zone, review: port } = this.#options;
    const { book } = this.#desk;
    const number = cardNumber(command.id);
    const entry = number === undefined ? undefined : book.byNumber(Number(number));
    if (entry?.change !== undefined)
      return answerChange(
        { kernel, book, port, act: this.#act },
        message,
        this.#cameIn(keptMs),
        command,
        entry,
        language,
      );
    return answerCard(kernel, book, message, command, language, { zone }, (params) =>
      this.#act("trust.approval_resolve", params),
    );
  }

  /** The questions that wait in this chat, as their cards say them, each in a line of its own. Empty when none does. */
  async waiting(chatId: string, language: Language): Promise<string> {
    const cards = await openCards(this.#desk, chatId, storedId(this.#options.appHome), language);
    return cards.map(({ text }) => text).join("\n");
  }

  /**
   * What is told to words that look like an answer to a card and are none: a short yes or no that names no card while a run waits for one, and a card
   * with words that say neither yes nor no. Nothing is decided, and no task begins with them. Undefined: the text is something else.
   */
  async hint(chatId: string, text: string, language: Language): Promise<string | undefined> {
    const number = namedCard(text);
    const card = number === undefined ? undefined : this.#desk.book.byNumber(number);
    if (card !== undefined && card.chat_id === chatId) {
      const id = `SIS-${card.n}`;
      if (card.change !== undefined) return say("card_use", language, { id });
      const cards = await openCards(this.#desk, chatId, storedId(this.#options.appHome), language);
      const open = cards.find(({ n }) => n === card.n);
      if (open === undefined) return say("refused_closed", language);
      return `${say("card_unclear", language)}\n${open.text}`;
    }
    if (!isShortWord(text)) return undefined;
    const waiting = await this.waiting(chatId, language);
    return waiting === "" ? undefined : `${say("card_bare", language)}\n${waiting}`;
  }

  /** The answer to `rollback`. */
  async rollback(
    message: InboundMessage,
    typed: string,
    language: Language,
  ): Promise<string | BoundReply> {
    const { kernel, appHome } = this.#options;
    const canAct = (await actingDevice(kernel, appHome)) !== null;
    return undoAsked({ ...this.#undoDesk, canAct }, message, typed, language);
  }

  /** Whether the text is a yes or a no, and a question of `rollback` waits for one in this chat. */
  isWord(message: InboundMessage, text: string): boolean {
    return wordOf(text) !== undefined && waitsForWord(this.#undo, message);
  }

  /** The answer to such a word. Undefined: something came after the question, and the word is about that. */
  answerWord(
    message: InboundMessage,
    keptMs: number,
    text: string,
    language: Language,
  ): Promise<string | BoundReply | undefined> {
    const cameIn = this.#cameIn(keptMs);
    return undoAnswer(this.#undoDesk, message, cameIn, wordOf(text) === "yes", language);
  }

  /**
   * The answer to a spoken yes or no while something waits for a typed one: the question of `rollback`, or a reminder (`hasReminder`). Nothing is decided
   * by it. Undefined: nothing waits for such a word, or it names a card.
   */
  async spokenWord(
    message: InboundMessage,
    text: string,
    hasReminder: boolean,
    language: Language,
  ): Promise<string | BoundReply | undefined> {
    if (!isShortWord(text) || namedCard(text) !== undefined) return undefined;
    const answer = await undoSpoken(this.#undoDesk, message, language);
    return answer ?? (hasReminder ? say("word_not_typed", language) : undefined);
  }

  /** The owner has asked for something else that a yes belongs to, so no change waits for one any more. */
  forget(chatId: string): void {
    this.#undo.drop(chatId);
  }

  /** The channel has a part of a reply. A yes can stand on it from now on. */
  arrived(part: string): void {
    const key = replyKeyOf(part);
    const now_ms = this.#options.clock.now().getTime();
    this.#desk.book.arrived(key, now_ms);
    this.#undo.arrived(key, now_ms);
  }

  /** A part of a reply is about to go to a chat. A yes there cannot stand on an earlier question from now on. */
  leaves(part: string, chatId: string): void {
    this.#undo.leaves(replyKeyOf(part), chatId);
  }

  /**
   * When a message was written down here. When that is still to come, the clock was set back since, and nobody knows any more what came first: the
   * message then counts as one from before everything that a yes can stand on.
   */
  #cameIn(keptMs: number): number {
    return keptMs > this.#options.clock.now().getTime() ? Number.NEGATIVE_INFINITY : keptMs;
  }

  get #undoDesk(): Omit<UndoDesk, "canAct"> {
    const { clock, review: port } = this.#options;
    return { book: this.#undo, cards: this.#desk.book, port, act: this.#act, clock };
  }

  readonly #act: DeviceAct = async (method, params) => {
    const { appHome, note } = this.#options;
    try {
      return await asDevice(appHome, method, params);
    } catch (error) {
      // The person hears it in plain words, and the log has the code of the kernel.
      if (error instanceof KernelError)
        note({ what: "answer_failed", code: error.code, detail: error.message });
      throw error;
    }
  };
}
