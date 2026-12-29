/**
 * Taking a change of the harness back from the phone, in two steps (plan §13 function 3, decision D67). `rollback` names the change and what goes
 * with it, and asks. A yes of the owner in the same chat within ten minutes does it, over the connection of the owner's device.
 *
 * The question waits in a book of its own, so a yes to a reminder never takes a change back, and a yes to this question keeps no reminder. A yes
 * counts for one change and once. It is asked for again when its question had not come to the chat yet, when something else came after it, or
 * when more would go back now than the question said.
 */
import type { Clock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { messageKey } from "../core/inbound.ts";
import { lengthOf } from "../core/split.ts";
import type { InboundMessage } from "../core/types.ts";
import { type CardBook, isAfter } from "./approvals.ts";
import { cardNumber } from "./commands.ts";
import type { DeviceAct } from "./device.ts";
import { isObject, KeptFile } from "./kept.ts";
import { type BoundReply, boundReply, TRAITS } from "./outgoing.ts";
import { inside } from "./paths.ts";
import { refusalOf, refusalText } from "./refusals.ts";
import { type NamedChange, partOf, type ReviewPort, type UndoView } from "./review.ts";
import { type Language, say } from "./words.ts";

/** So long a yes counts, on the clock of the phone and on the one of this computer. */
export const UNDO_WINDOW_MS = 10 * 60_000;
/** The word that the record keeps when the owner gives no reason. The command line writes the same one. */
const OWNER_UNDO = "OWNER_UNDO";
/** A longer question is asked at the computer: all of it stands in one message. */
const MOST_CHARS = 3_000;

/** A question that waits for the yes of the owner. There is one for each chat, and a newer one takes its place. */
export interface UndoOffer {
  readonly chat_id: string;
  readonly candidate_id: string;
  readonly short: string;
  /** The IDs of the later changes that the question has named. */
  readonly later: readonly string[];
  /** The key of the reply that asks. */
  readonly key: string;
  /** When the owner sent the command, on the clock of the phone. */
  readonly asked_at: string;
  readonly offered_ms: number;
  /** Since when the channel has the question. */
  readonly arrived_ms?: number;
  /** Something else went to the chat after the question had come. */
  readonly interrupted?: true;
  /** The message that has answered it. No other one does any more. */
  readonly taken_by?: string;
  /** What that message heard, when it was no yes that the kernel got. */
  readonly ended?: Ended;
}
type Ended = "undo_late" | "undo_dropped" | "undo_over";

const isOffer = (one: unknown): boolean =>
  isObject(one) &&
  ["chat_id", "candidate_id", "short", "key", "asked_at"].every(
    (name) => typeof one[name] === "string",
  ) &&
  Array.isArray(one.later) &&
  typeof one.offered_ms === "number";

/** The questions, in a file of the plugin's folder. A damaged file is put beside: the owner then asks once more. */
export class UndoBook {
  readonly #kept: KeptFile<readonly UndoOffer[]>;

  private constructor(file: string) {
    const shape = (value: unknown) =>
      Array.isArray(value) && value.every(isOffer) ? (value as readonly UndoOffer[]) : undefined;
    this.#kept = new KeptFile<readonly UndoOffer[]>(file, shape, []);
  }

  static open(appHome: string): UndoBook {
    return new UndoBook(inside(appHome, "undo.json"));
  }

  of(chatId: string): UndoOffer | undefined {
    return this.#kept.read().find(({ chat_id }) => chat_id === chatId);
  }

  offer(offer: UndoOffer): void {
    this.#kept.change((all) => [...all.filter(({ chat_id }) => chat_id !== offer.chat_id), offer]);
  }

  drop(chatId: string): void {
    if (this.of(chatId) === undefined) return;
    this.#kept.change((all) => all.filter(({ chat_id }) => chat_id !== chatId));
  }

  /** Its answer has come with this message. Handled again after a stop, the message hears the same. */
  take(chatId: string, message: string, ended?: Ended): void {
    const taken = { taken_by: message, ...(ended === undefined ? {} : { ended }) };
    this.#change((offer) => (offer.chat_id === chatId ? { ...offer, ...taken } : offer));
  }

  /** The channel has the reply with this key since `now_ms`. When it is a question, a yes to it can count from now on. */
  arrived(key: string, now_ms: number): void {
    this.#change((offer) =>
      offer.key === key && offer.arrived_ms === undefined
        ? { ...offer, arrived_ms: now_ms }
        : offer,
    );
  }

  /**
   * A reply is about to go to this chat. When it is not the question itself, it stands behind one that has come, so nobody knows any more what
   * a yes is about. This is written before the reply goes, because the person can read it long before the channel says that it is there.
   */
  leaves(key: string, chatId: string): void {
    this.#change((offer) => {
      const isBehind = offer.arrived_ms !== undefined && offer.key !== key;
      return isBehind && offer.chat_id === chatId && offer.interrupted !== true
        ? { ...offer, interrupted: true }
        : offer;
    });
  }

  /** Writes only what is news. */
  #change(step: (offer: UndoOffer) => UndoOffer): void {
    if (this.#kept.read().some((offer) => step(offer) !== offer))
      this.#kept.change((all) => all.map(step));
  }
}

export interface UndoDesk {
  readonly book: UndoBook;
  readonly cards: CardBook;
  readonly port: ReviewPort | undefined;
  readonly act: DeviceAct;
  readonly clock: Clock;
  /** Whether a device of the owner answers here. */
  readonly canAct: boolean;
}

const undoCommand = (id: string): string => `${BRAND.command} undo ${id}`;

/**
 * The answer to `rollback`: the question, or the sentence that says why there is none. Nothing is taken back here. The newest command counts: when
 * it is no question, the one before it is none any more.
 */
export async function undoAsked(
  desk: UndoDesk,
  message: InboundMessage,
  typed: string,
  language: Language,
): Promise<string | BoundReply> {
  const answer = await askedAbout(desk, message, typed, language);
  if (typeof answer === "string") desk.book.drop(message.chat_id);
  return answer;
}

async function askedAbout(
  desk: UndoDesk,
  message: InboundMessage,
  typed: string,
  language: Language,
): Promise<string | BoundReply> {
  const { port, cards, canAct } = desk;
  const history = `${BRAND.command} history --changes`;
  // Without a device it is the command for the computer. It takes a change and not an artifact, so the answer says where the change is listed.
  if (port === undefined || !canAct)
    return say("rollback_at_computer", language, {
      artifact: typed,
      history,
      command: undoCommand("CHANGE"),
    });
  const number = cardNumber(typed);
  const card = number === undefined ? undefined : cards.byNumber(Number(number));
  if (number !== undefined && card?.change === undefined) return say("refused_unknown", language);
  if (card !== undefined && card.chat_id !== message.chat_id)
    return say("refused_foreign", language);
  const view = await port.undoable(card?.change?.candidate_id ?? typed);
  if (view.kind === "none") return say("undo_none", language, { typed, history });
  if (view.kind === "many") return say("undo_many", language, { typed });
  return ask(desk, message, view, language);
}

type OfOne = Exclude<UndoView, { readonly kind: "none" | "many" }>;

const lineOf = ({ short, what }: NamedChange): string => `- [${short}] ${what}`;

/** Asks about one change, and writes the question down before it goes out. `before` says why it is asked once more, when an answer was not counted. */
function ask(
  { book, clock }: Pick<UndoDesk, "book" | "clock">,
  message: InboundMessage,
  view: OfOne,
  language: Language,
  before?: "undo_again" | "word_not_typed",
): string | BoundReply {
  const { candidate_id, short, what } = view.change;
  const values = { id: short, command: undoCommand(short) };
  if (view.kind !== "goes_back") return say(`undo_${view.kind}`, language, values);
  const inWords = (one: Exclude<Language, "both">): string[] => [
    ...(before === undefined ? [] : [say(before, one)]),
    say("undo_ask", one, {
      ...partOf({ ring: view.ring, kind: view.part_kind }, one),
      ...{ part: view.part, id: short, what },
    }),
    ...(view.later.length === 0 ? [] : [say("undo_later", one), ...view.later.map(lineOf)]),
    say("undo_say_yes", one),
  ];
  const text = (language === "both" ? (["el", "en"] as const) : [language])
    .flatMap(inWords)
    .join("\n");
  if (lengthOf(text, TRAITS.counts) > MOST_CHARS) return say("undo_at_computer", language, values);
  const reply = boundReply(message, text);
  // The same command, handled again after a stop, asks the same question. The chat may have it already.
  if (book.of(message.chat_id)?.key !== reply.key)
    book.offer({
      ...{ chat_id: message.chat_id, candidate_id, short, key: reply.key },
      later: view.later.map((one) => one.candidate_id),
      asked_at: message.received_at,
      offered_ms: clock.now().getTime(),
    });
  return reply;
}

const phoneTime = (text: string): number => Date.parse(text);

/** Whether a yes or a no can be one to this question: nobody has answered it, and the words were not written before the command. */
const isFor = (offer: UndoOffer, message: InboundMessage): boolean =>
  offer.taken_by === undefined
    ? phoneTime(message.received_at) >= phoneTime(offer.asked_at)
    : offer.taken_by === messageKey(message);

/** Whether these words come too long after the question. A clock that was set back does not make the time longer. */
function isLate(offer: UndoOffer, message: InboundMessage, clock: Clock): boolean {
  const sinceAsked = phoneTime(message.received_at) - phoneTime(offer.asked_at);
  const sinceOffered = clock.now().getTime() - offer.offered_ms;
  return Math.max(sinceAsked, Math.abs(sinceOffered)) > UNDO_WINDOW_MS;
}

/** Whether a question of this file waits for a yes or a no in the chat of the message. */
export function waitsForWord(book: UndoBook, message: InboundMessage): boolean {
  const offer = book.of(message.chat_id);
  return offer !== undefined && isFor(offer, message);
}

/**
 * The answer to a yes or a no of the owner, when it is one to a question of this file. Undefined: it is about something else, and the reminders
 * or the core take it.
 */
export async function undoAnswer(
  desk: Omit<UndoDesk, "canAct">,
  message: InboundMessage,
  keptMs: number,
  isYes: boolean,
  language: Language,
): Promise<string | BoundReply | undefined> {
  const { book, clock, port } = desk;
  const offer = book.of(message.chat_id);
  if (offer === undefined || port === undefined || !isFor(offer, message)) return undefined;
  const name = messageKey(message);
  const end = (ended: Ended): string => {
    book.take(message.chat_id, name, ended);
    return say(ended, language, { id: offer.short });
  };
  if (offer.ended !== undefined) return end(offer.ended);
  // This very yes was counted before a stop, and the kernel may have heard it.
  const wasCounted = offer.taken_by !== undefined;
  if (!wasCounted) {
    const isTooLate = isLate(offer, message, clock);
    if (isTooLate || !isYes) {
      if (offer.interrupted !== true) return end(isTooLate ? "undo_late" : "undo_dropped");
      book.drop(message.chat_id);
      return undefined;
    }
    if (message.reply_to !== undefined) return say("refused_quote", language);
  }
  const view = await port.undoable(offer.candidate_id);
  // The same command gets the first answer of the kernel again.
  if (view.kind !== "goes_back")
    return wasCounted ? takeBack(desk, offer, name, language) : end("undo_over");
  const isOneToThis =
    wasCounted || (isAfter(message, keptMs, offer.arrived_ms) && offer.interrupted !== true);
  const isNamed = view.later.every(({ candidate_id }) => offer.later.includes(candidate_id));
  if (!isOneToThis || !isNamed) return ask(desk, message, view, language, "undo_again");
  book.take(message.chat_id, name);
  return takeBack(desk, offer, name, language);
}

/**
 * The answer to a spoken yes or no, which never counts for a question of this file. The question is asked once more, because the words that were
 * heard have gone to the chat behind it, and a typed yes would not stand on it any more. Undefined: no question waits.
 */
export async function undoSpoken(
  desk: Omit<UndoDesk, "canAct">,
  message: InboundMessage,
  language: Language,
): Promise<string | BoundReply | undefined> {
  const { book, clock, port } = desk;
  const offer = book.of(message.chat_id);
  const isOpen = offer !== undefined && offer.taken_by === undefined && isFor(offer, message);
  if (!isOpen || port === undefined || isLate(offer, message, clock)) return undefined;
  const view = await port.undoable(offer.candidate_id);
  return view.kind === "goes_back"
    ? ask(desk, message, view, language, "word_not_typed")
    : say("undo_over", language, { id: offer.short });
}

/** The kernel takes it back, or says why not. */
async function takeBack(
  { act }: Pick<UndoDesk, "act">,
  { candidate_id, short, later }: UndoOffer,
  message: string,
  language: Language,
): Promise<string> {
  try {
    await act("promotion.roll_back", {
      command_id: `whatsapp-undo-${message}`,
      candidate_id,
      reason: OWNER_UNDO,
      with_later: later.length > 0,
    });
    return say("undo_done", language, { id: short });
  } catch (error) {
    const values = { id: short, command: undoCommand(short) };
    return refusalText(refusalOf(error), "rollback", values, language);
  }
}
