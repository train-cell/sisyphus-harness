/**
 * The socket of the WhatsApp plugin (plan §13, R17, R19, R34, R35, R56). The interface below holds only the calls that the plugin makes to the
 * library, and nothing else. The real library is loaded only after the switch is on, and the shapes written here are what the plugin expects:
 * they must be checked against the real library before its first use (pending-live). Nothing in this file is connected to a phone.
 */
import { OWN_ID_PREFIX, REPLY_PREFIX } from "../core/echo.ts";
import {
  type ChannelTraits,
  type ChannelTransport,
  type DeliveryResult,
  type InboundMessage,
  type LookupResult,
  type OutboundMessage,
  parseInbound,
} from "../core/types.ts";
import { canonicalId, chatKindOf } from "./identity.ts";
import { markedText, type OutgoingContent, ownIdOf } from "./outgoing.ts";

/** The calls of the library that the plugin makes. */
export interface WhatsAppSocket {
  connect(): Promise<void>;
  close(): Promise<void>;
  /**
   * Sends one message with the id that we choose, and waits for the word of the server: `delivered` when it has it, `refused` when it does not
   * take it, `uncertain` when it said nothing in time. Throws when the library cannot send it.
   */
  sendMessage(
    jid: string,
    content: OutgoingContent,
    options: { readonly messageId: string },
  ): Promise<DeliveryResult>;
  /** Every message that this account receives or sends, as the library gives it. */
  onRawMessage(handler: (raw: RawMessage) => void): void;
  /**
   * What the account says about one of our messages, by the ID that we chose for it: `present` when the account has it, `absent` when it does
   * not, `unknown` when it cannot say. It is asked at any time, also after a restart, so that a process without a record of the send can learn.
   * Without a connection it throws `ERR_CHANNEL_DOWN`, so that nothing is begun.
   */
  find(messageId: string): Promise<LookupResult>;
}

/** What the library gives for one message, as the plugin reads it. Plain data: the fields it reads, and no others. */
export interface RawMessage {
  readonly key: {
    readonly remoteJid: string;
    readonly id: string;
    readonly fromMe: boolean;
    readonly participant?: string;
  };
  /** Seconds since the epoch, as the library gives it. */
  readonly messageTimestamp: number;
  readonly message?: RawContent;
}

export interface RawContext {
  readonly isForwarded?: boolean;
  readonly stanzaId?: string;
  readonly mentionedJid?: readonly string[];
}

export interface RawContent {
  readonly conversation?: string;
  readonly extendedTextMessage?: { readonly text: string; readonly contextInfo?: RawContext };
  readonly audioMessage?: { readonly ptt?: boolean; readonly contextInfo?: RawContext };
  /** An edit of an earlier message comes as this protocol message, and not as a new text. */
  readonly protocolMessage?: {
    readonly type: "MESSAGE_EDIT" | string;
    readonly key: { readonly id: string };
    readonly editedMessage?: RawContent;
  };
}

/** What one raw message is for the plugin. Only `message` is passed to the core. */
export type Mapped =
  | { readonly kind: "message"; readonly message: InboundMessage; readonly mentioned: boolean }
  | {
      readonly kind: "refused";
      readonly reason: "edited";
      readonly chat_id: string;
      readonly sender_id: string;
    }
  | { readonly kind: "own"; readonly id: string }
  | { readonly kind: "ignored"; readonly reason: "bot" | "unreadable" };

const BOT_DOMAIN = "@bot";

function contextOf(content: RawContent | undefined): RawContext | undefined {
  return content?.extendedTextMessage?.contextInfo ?? content?.audioMessage?.contextInfo;
}

function textOf(content: RawContent | undefined): string | undefined {
  return content?.conversation ?? content?.extendedTextMessage?.text;
}

/**
 * One raw message as the plugin sees it. `account` is the canonical ID of this account. An edited message is refused and not passed on, so
 * that the edit is never read as a new message. A forwarded one is passed on as free text, marked as forwarded. A message of a bot is not
 * answered. An echo of the plugin's own part is `own`.
 */
export function mapRaw(
  raw: RawMessage,
  account: string,
  aliases: ReadonlyMap<string, string> = new Map(),
): Mapped {
  const { remoteJid, id, fromMe } = raw.key;
  const senderJid = fromMe ? account : (raw.key.participant ?? remoteJid);
  if (
    fromMe &&
    (id.startsWith(OWN_ID_PREFIX) || (textOf(raw.message) ?? "").startsWith(REPLY_PREFIX))
  )
    return { kind: "own", id };
  if (senderJid.endsWith(BOT_DOMAIN)) return { kind: "ignored", reason: "bot" };
  const chat_id = canonicalId(remoteJid, aliases);
  const sender_id = fromMe ? account : canonicalId(senderJid, aliases);
  // The kind is read from the address as the library gives it: the canonical form of a group has no group part to read.
  const chatKind = chat_id === undefined ? undefined : chatKindOf(remoteJid);
  if (chat_id === undefined || sender_id === undefined || chatKind === undefined)
    return { kind: "ignored", reason: "unreadable" };
  if (raw.message?.protocolMessage?.type === "MESSAGE_EDIT")
    return { kind: "refused", reason: "edited", chat_id, sender_id };
  const context = contextOf(raw.message);
  // A forwarded text is passed on as free text, marked, and is never a command or an answer to a card (the channel decides that).
  const forwarded = context?.isForwarded === true;
  const voice = raw.message?.audioMessage?.ptt === true;
  const text = voice ? undefined : textOf(raw.message);
  const message = parseInbound({
    channel: "whatsapp",
    account,
    message_id: id,
    sender_id,
    chat_id,
    chat_kind: chatKind,
    kind: voice ? "voice" : "text",
    text,
    media_ref: voice ? id : undefined,
    forwarded: forwarded ? true : undefined,
    reply_to: context?.stanzaId,
    received_at: new Date(raw.messageTimestamp * 1000).toISOString(),
  });
  const mentioned = (context?.mentionedJid ?? []).some(
    (jid) => canonicalId(jid, aliases) === account,
  );
  return { kind: "message", message, mentioned };
}

/** The address of a chat on the library: a person's number, or a group's ID. */
function jidOf(chat: string): string {
  return chat.startsWith("group:") ? chat.slice("group:".length) : `${chat}@s.whatsapp.net`;
}

export interface Refusal {
  readonly reason: "edited";
  readonly chat_id: string;
  readonly sender_id: string;
}

export interface SocketTransportOptions {
  readonly socket: WhatsAppSocket;
  /** The canonical ID of this account. */
  readonly account: string;
  readonly traits: ChannelTraits;
  readonly aliases?: ReadonlyMap<string, string>;
}

/** How long before a failed handler gets its message again. A copy does no harm, and a loss does. */
const RETRY_MS = 1000;

/**
 * The channel side of the socket: it sends parts with ids of its own, learns their echoes, refuses edited messages before the core sees them,
 * passes forwarded ones on marked, and delivers each other message to the handlers in order. A handler that fails gets the message again after a
 * short wait.
 */
export class SocketTransport implements ChannelTransport {
  readonly traits: ChannelTraits;
  readonly #options: SocketTransportOptions;
  readonly #handlers: Array<(message: InboundMessage) => unknown> = [];
  readonly #refused: Array<(refusal: Refusal) => void> = [];
  readonly #failed: Array<(error: unknown) => void> = [];
  readonly #echoes = new Set<string>();
  readonly #queue: InboundMessage[] = [];
  #draining = false;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(options: SocketTransportOptions) {
    this.#options = options;
    this.traits = options.traits;
  }

  async connect(): Promise<void> {
    // The handler is set before the connection opens, so that no message of the first moments is missed.
    this.#options.socket.onRawMessage((raw) => this.#take(raw));
    await this.#options.socket.connect();
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#retry !== null) clearTimeout(this.#retry);
    this.#retry = null;
    await this.#options.socket.close();
  }

  onMessage(handler: (message: InboundMessage) => unknown): void {
    this.#handlers.push(handler);
  }

  onRefused(handler: (refusal: Refusal) => void): void {
    this.#refused.push(handler);
  }

  /** A handler that failed. The message is brought again; the error is told here and not swallowed. */
  onFailure(handler: (error: unknown) => void): void {
    this.#failed.push(handler);
  }

  async send(message: OutboundMessage, index: number): Promise<DeliveryResult> {
    const part = markedText(message, index);
    // A throw here is the library's refusal to send, which the core counts as uncertain: lookup decides later.
    return this.#options.socket.sendMessage(jidOf(message.chat_id), part.content, {
      messageId: part.messageId,
    });
  }

  /** Whether the message with this key is there. The echo of the account is the answer when it came; else the account is asked. */
  async lookup(key: string): Promise<LookupResult> {
    const id = ownIdOf(key);
    if (this.#echoes.has(id)) return "present";
    return this.#options.socket.find(id);
  }

  #take(raw: RawMessage): void {
    const mapped = mapRaw(raw, this.#options.account, this.#options.aliases);
    if (mapped.kind === "own") {
      this.#echoes.add(mapped.id);
      return;
    }
    if (mapped.kind === "ignored") return;
    if (mapped.kind === "refused") {
      const refusal: Refusal = {
        reason: mapped.reason,
        chat_id: mapped.chat_id,
        sender_id: mapped.sender_id,
      };
      for (const handler of this.#refused) handler(refusal);
      return;
    }
    this.#queue.push(mapped.message);
    void this.#drain();
  }

  async #drain(): Promise<void> {
    if (this.#draining || this.#closed) return;
    this.#draining = true;
    try {
      while (this.#queue.length > 0 && !this.#closed) {
        const message = this.#queue[0];
        if (message === undefined) break;
        try {
          for (const handler of this.#handlers) await handler(message);
        } catch (error) {
          for (const handler of this.#failed) handler(error);
          this.#scheduleRetry();
          return;
        }
        this.#queue.shift();
      }
    } finally {
      this.#draining = false;
    }
  }

  #scheduleRetry(): void {
    if (this.#closed || this.#retry !== null) return;
    this.#retry = setTimeout(() => {
      this.#retry = null;
      void this.#drain();
    }, RETRY_MS);
  }
}
