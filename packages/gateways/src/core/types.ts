/**
 * The shapes of messages between the channels and the harness (plan §13). This file is their one owner: every other part of the
 * gateway layer uses these names, and defines none of its own. Text from a channel is data of a sender. It is checked here
 * and is never read as an instruction.
 */
import { GatewayError } from "./errors.ts";

export type ChatKind = "private" | "group";
/**
 * `edited` is a change of an earlier message: what came first counts, and the new words are not read. `unread` is something that a person sent
 * and that the channel cannot read: a picture, a file, or a text that is longer than the most. Neither of them begins a task.
 */
export type MessageKind = "text" | "voice" | "edited" | "unread";
/** `uncertain` means the channel did not say. The message may or may not have arrived. */
export type DeliveryResult = "delivered" | "refused" | "uncertain";
/** `unknown` means the channel cannot tell whether a part arrived. Then nobody sends it again on a guess. */
export type LookupResult = "present" | "absent" | "unknown";

/**
 * One message as a channel brings it. The harness can be connected to the account of the owner, so a channel brings what this account has
 * sent, too. What the harness itself has sent is known again by `message_id`, when the channel lets us choose it (`partKey`), or by the prefix
 * of its text. A channel that does neither for a message without text has to leave that message out.
 */
export interface InboundMessage {
  readonly channel: string;
  /** Written like `sender_id`: the two are compared. */
  readonly account: string;
  readonly message_id: string;
  readonly sender_id: string;
  /** Of the chat that an account has with itself, the account. */
  readonly chat_id: string;
  readonly chat_kind: ChatKind;
  readonly reply_to?: string;
  readonly kind: MessageKind;
  readonly text?: string;
  readonly media_ref?: string;
  /**
   * The text was forwarded from another message (a change of the core, M6.4): it is data of another person. The harness never reads it as an
   * order: its tags do not pick a project, and an answer gets it as quoted text. A channel never reads it as a command or as an answer.
   */
  readonly forwarded?: boolean;
  readonly received_at: string;
}

export interface OutboundMessage {
  readonly channel: string;
  readonly chat_id: string;
  readonly reply_to?: string;
  readonly parts: readonly string[];
  readonly idempotency_key: string;
}

/**
 * What a channel says of itself. `counts` is how it measures the length of a message: some count what a person sees as one letter, others
 * the characters of Unicode, the units of UTF-16 or bytes, and for an emoji these differ by a factor of ten.
 */
export interface ChannelTraits {
  readonly counts: "graphemes" | "characters" | "utf16" | "bytes";
  /** The longest message, in that measure. */
  readonly most: number;
  /** After so long a message whose sending gave no answer arrives no more. Before that, `absent` does not mean that it never will. */
  readonly settle_ms: number;
}

/** The channel side of one connection. A real channel and the mock transport both implement it. */
export interface ChannelTransport {
  readonly traits: ChannelTraits;
  connect(): Promise<void>;
  close(): Promise<void>;
  /**
   * Sends part `index` of the message. The part is named by `partKey(message, index)`. An error counts as `uncertain`: this chat waits until
   * the channel has said whether the part is there, and the error is told.
   */
  send(message: OutboundMessage, index: number): Promise<DeliveryResult>;
  /** Asks the channel whether a part with this key has arrived. */
  lookup(key: string): Promise<LookupResult>;
  /**
   * A message counts as taken when the handler is done: then it is on the disk of this computer. When it fails, the transport brings the
   * message again. A copy does no harm, and a loss does. What the handler gives back is waited for and not looked at.
   */
  onMessage(handler: (message: InboundMessage) => unknown): void;
}

/** The key that the channel knows a part by. The same message always gives the same keys. */
export function partKey(message: OutboundMessage, index: number): string {
  return `${message.idempotency_key}/${index}`;
}

const MOST_TEXT = 20_000;
/** One word without control characters. They could hide a second value, or make two names look like one. */
const ID = /^[^\s\p{Cc}\p{Cf}]{1,200}$/u;
const CHAT_KINDS: readonly string[] = ["private", "group"];
const MESSAGE_KINDS: readonly string[] = ["text", "voice", "edited", "unread"];
const INBOUND_FIELDS = new Set([
  "channel",
  "account",
  "message_id",
  "sender_id",
  "chat_id",
  "chat_kind",
  "reply_to",
  "kind",
  "text",
  "media_ref",
  "forwarded",
  "received_at",
]);
const OUTBOUND_FIELDS = new Set(["channel", "chat_id", "reply_to", "parts", "idempotency_key"]);

type Plain = Record<string, unknown>;

function plainObject(value: unknown, code: string): Plain {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new GatewayError(code, "the message is not an object");
  return value as Plain;
}

/** An identifier: a text of one word, so that no space or line break can hide a second value in it. */
function idField(object: Plain, name: string, code: string): void {
  const value = object[name];
  if (typeof value !== "string" || !ID.test(value) || !value.isWellFormed())
    throw new GatewayError(code, `${name} has to be a text of one word`);
}

/** The length in units is looked at first, so that a text of any size is not taken apart only to be refused. */
const isTextUpTo = (text: string, most: number): boolean =>
  text.length <= most * 2 && text.isWellFormed() && [...text].length <= most;

/** Whether a text can be the text of a message. A channel brings one that cannot be as `unread`, so that its sender hears of it. */
export const isReadable = (text: string): boolean => isTextUpTo(text, MOST_TEXT);

/** Checks an inbound message: exactly these fields, and each of them of its type. Anything else is refused. */
export function parseInbound(value: unknown): InboundMessage {
  const object = plainObject(value, "ERR_INBOUND_SHAPE");
  const unknown = Object.keys(object).find((name) => !INBOUND_FIELDS.has(name));
  if (unknown !== undefined)
    throw new GatewayError("ERR_INBOUND_SHAPE", "a field is not known here");
  for (const name of ["channel", "account", "message_id", "sender_id", "chat_id", "received_at"])
    idField(object, name, "ERR_INBOUND_SHAPE");
  for (const name of ["reply_to", "media_ref"])
    if (object[name] !== undefined) idField(object, name, "ERR_INBOUND_SHAPE");
  if (typeof object.chat_kind !== "string" || !CHAT_KINDS.includes(object.chat_kind))
    throw new GatewayError("ERR_INBOUND_SHAPE", "chat_kind is private or group");
  if (typeof object.kind !== "string" || !MESSAGE_KINDS.includes(object.kind))
    throw new GatewayError("ERR_INBOUND_SHAPE", "kind is text, voice, edited or unread");
  if (object.forwarded !== undefined && typeof object.forwarded !== "boolean")
    throw new GatewayError("ERR_INBOUND_SHAPE", "forwarded is true or false");
  const text = object.text;
  if (text !== undefined && (typeof text !== "string" || !isReadable(text)))
    throw new GatewayError(
      "ERR_INBOUND_SHAPE",
      `text is Unicode with at most ${MOST_TEXT} characters`,
    );
  if (
    !Number.isFinite(Date.parse(String(object.received_at))) ||
    !String(object.received_at).endsWith("Z")
  )
    throw new GatewayError("ERR_INBOUND_SHAPE", "received_at is a UTC time");
  // A field without a value is no field. It could not be written down.
  const given = Object.entries(object).filter(([, field]) => field !== undefined);
  return Object.fromEntries(given) as unknown as InboundMessage;
}

/** Checks an outbound message: at least one part, and no part that is empty. */
export function parseOutbound(value: unknown): OutboundMessage {
  const object = plainObject(value, "ERR_OUTBOUND_SHAPE");
  const unknown = Object.keys(object).find((name) => !OUTBOUND_FIELDS.has(name));
  if (unknown !== undefined)
    throw new GatewayError("ERR_OUTBOUND_SHAPE", "a field is not known here");
  for (const name of ["channel", "chat_id", "idempotency_key"])
    idField(object, name, "ERR_OUTBOUND_SHAPE");
  if (object.reply_to !== undefined) idField(object, "reply_to", "ERR_OUTBOUND_SHAPE");
  const parts = object.parts;
  if (!Array.isArray(parts) || parts.length === 0)
    throw new GatewayError("ERR_OUTBOUND_SHAPE", "parts is a list with at least one text");
  for (const part of parts)
    if (typeof part !== "string" || part.trim() === "" || !part.isWellFormed())
      throw new GatewayError("ERR_OUTBOUND_SHAPE", "a part is a text with something in it");
  return object as unknown as OutboundMessage;
}

export { MockTransport } from "./mock-transport.ts";
