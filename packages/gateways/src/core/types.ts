/**
 * The shapes of messages between the channels and the harness (plan §13). This file is their one owner: every other part of the
 * gateway layer uses these names, and defines none of its own. Text from a channel is data of a sender. It is checked here
 * and is never read as an instruction.
 */
import { GatewayError } from "./errors.ts";

export type ChatKind = "private" | "group";
export type MessageKind = "text" | "voice";
/** `uncertain` means the channel did not say. The message may or may not have arrived. */
export type DeliveryResult = "delivered" | "refused" | "uncertain";
/** `unknown` means the channel cannot tell whether a part arrived. Then nobody sends it again on a guess. */
export type LookupResult = "present" | "absent" | "unknown";

export interface InboundMessage {
  readonly channel: string;
  readonly account: string;
  readonly message_id: string;
  readonly sender_id: string;
  readonly chat_id: string;
  readonly chat_kind: ChatKind;
  readonly reply_to?: string;
  readonly kind: MessageKind;
  readonly text?: string;
  readonly media_ref?: string;
  readonly received_at: string;
}

export interface OutboundMessage {
  readonly channel: string;
  readonly chat_id: string;
  readonly reply_to?: string;
  readonly parts: readonly string[];
  readonly idempotency_key: string;
}

/** The channel side of one connection. A real channel and the mock transport both implement it. */
export interface ChannelTransport {
  connect(): Promise<void>;
  close(): Promise<void>;
  /** Sends part `index` of the message. The part is named by `partKey(message, index)`. */
  send(message: OutboundMessage, index: number): Promise<DeliveryResult>;
  /** Asks the channel whether a part with this key has arrived. */
  lookup(key: string): Promise<LookupResult>;
  onMessage(handler: (message: InboundMessage) => void): void;
}

/** The key that the channel knows a part by. The same message always gives the same keys. */
export function partKey(message: OutboundMessage, index: number): string {
  return `${message.idempotency_key}/${index}`;
}

const MOST_TEXT = 20_000;
const ID = /^[^\s]{1,200}$/;
const CHAT_KINDS: readonly string[] = ["private", "group"];
const MESSAGE_KINDS: readonly string[] = ["text", "voice"];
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
  if (typeof value !== "string" || !ID.test(value))
    throw new GatewayError(code, `${name} has to be a text of one word`);
}

/** Checks an inbound message: exactly these fields, and each of them of its type. Anything else is refused. */
export function parseInbound(value: unknown): InboundMessage {
  const object = plainObject(value, "ERR_INBOUND_SHAPE");
  const unknown = Object.keys(object).find((name) => !INBOUND_FIELDS.has(name));
  if (unknown !== undefined)
    throw new GatewayError("ERR_INBOUND_SHAPE", "a field is not known here");
  for (const name of ["channel", "account", "message_id", "sender_id", "chat_id", "received_at"])
    idField(object, name, "ERR_INBOUND_SHAPE");
  if (typeof object.chat_kind !== "string" || !CHAT_KINDS.includes(object.chat_kind))
    throw new GatewayError("ERR_INBOUND_SHAPE", "chat_kind is private or group");
  if (typeof object.kind !== "string" || !MESSAGE_KINDS.includes(object.kind))
    throw new GatewayError("ERR_INBOUND_SHAPE", "kind is text or voice");
  const text = object.text;
  if (text !== undefined && (typeof text !== "string" || [...text].length > MOST_TEXT))
    throw new GatewayError("ERR_INBOUND_SHAPE", `text is a string of at most ${MOST_TEXT} letters`);
  if (
    !Number.isFinite(Date.parse(String(object.received_at))) ||
    !String(object.received_at).endsWith("Z")
  )
    throw new GatewayError("ERR_INBOUND_SHAPE", "received_at is a UTC time");
  return object as unknown as InboundMessage;
}

/** Checks an outbound message: at least one part, and no part that is empty. */
export function parseOutbound(value: unknown): OutboundMessage {
  const object = plainObject(value, "ERR_OUTBOUND_SHAPE");
  const unknown = Object.keys(object).find((name) => !OUTBOUND_FIELDS.has(name));
  if (unknown !== undefined)
    throw new GatewayError("ERR_OUTBOUND_SHAPE", "a field is not known here");
  for (const name of ["channel", "chat_id", "idempotency_key"])
    idField(object, name, "ERR_OUTBOUND_SHAPE");
  const parts = object.parts;
  if (!Array.isArray(parts) || parts.length === 0)
    throw new GatewayError("ERR_OUTBOUND_SHAPE", "parts is a list with at least one text");
  for (const part of parts)
    if (typeof part !== "string" || part.trim() === "")
      throw new GatewayError("ERR_OUTBOUND_SHAPE", "a part is an empty text");
  return object as unknown as OutboundMessage;
}

export { MockTransport } from "./mock-transport.ts";
