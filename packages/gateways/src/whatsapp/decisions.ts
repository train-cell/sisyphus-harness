/**
 * What the owner decides from the chat (plan §13 function 3, Appendix B, decisions D49 and D67): the answers to the cards of the kernel's
 * questions and of the changes that wait, and taking a change back. The channel gives the messages here and sends what this file answers. Every
 * decision is the kernel's, over the connection of the owner's device.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import type { GatewayEvent } from "../core/gateway.ts";
import type { ChannelTraits, InboundMessage } from "../core/types.ts";
import { answerCard, CardBook, type CardDesk, finishCards, sendNewCards } from "./approvals.ts";
import { type AnswerCommand, answerChange } from "./change-answer.ts";
import { sendNewChangeCards } from "./change-cards.ts";
import { cardNumber, foldWord } from "./commands.ts";
import { actingDevice, asDevice, canAnswerHere, type DeviceAct } from "./device.ts";
import { type BoundReply, replyKeyOf } from "./outgoing.ts";
import { askOf } from "./reminders.ts";
import type { ReviewPort } from "./review.ts";
import { UndoBook, type UndoDesk, undoAnswer, undoAsked, waitsForWord } from "./undo.ts";
import type { Language } from "./words.ts";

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
    await sendNewCards(this.#desk, canAnswerHere(appHome));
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
