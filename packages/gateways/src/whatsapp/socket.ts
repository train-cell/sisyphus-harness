/**
 * The socket of the WhatsApp plugin (plan §13, R17, R19, R34, R35, R56). The interface below holds only the calls that the plugin makes to the
 * library, and nothing else. The real library is loaded only after the switch is on, and the shapes written here are what the plugin expects:
 * they must be checked against the real library before its first use (pending-live). Nothing in this file is connected to a phone.
 */
import { OWN_ID_PREFIX, REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import {
  type ChannelTraits,
  type ChannelTransport,
  type DeliveryResult,
  type InboundMessage,
  isReadable,
  type LookupResult,
  type MessageKind,
  type OutboundMessage,
  parseInbound,
} from "../core/types.ts";
import { canonicalId, chatKindOf } from "./identity.ts";
import {
  markedPicture,
  markedText,
  markedVoice,
  type OutgoingContent,
  ownIdOf,
} from "./outgoing.ts";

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
  /** The sound of the voice note with this ID, at most `most` bytes. Throws when it cannot be loaded. */
  loadNote(id: string, most: number): Promise<Uint8Array>;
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
  /** It changes an earlier message. The new words are not taken along: nobody reads them. */
  readonly isEdit?: boolean;
  /** Something that a person sent and that has no words to read here: a picture, a file, a place, music. */
  readonly isOther?: boolean;
}

/** What one raw message is for the plugin. Only `message` is passed to the core. */
export type Mapped =
  | { readonly kind: "message"; readonly message: InboundMessage; readonly mentioned: boolean }
  | { readonly kind: "own"; readonly id: string }
  /**
   * `signal`: a reaction, a message taken back, the keys of a group. No person waits for an answer to it. `two_senders`: a private message
   * whose sender is not the person of its chat, `lid_without_alias`: the same, and one of the two is a `@lid` that the owner has not named.
   */
  | {
      readonly kind: "ignored";
      readonly reason: "bot" | "unreadable" | "signal" | "two_senders" | "lid_without_alias";
    };

const BOT_DOMAIN = "@bot";

function contextOf(content: RawContent | undefined): RawContext | undefined {
  return content?.extendedTextMessage?.contextInfo ?? content?.audioMessage?.contextInfo;
}

function textOf(content: RawContent | undefined): string | undefined {
  return content?.conversation ?? content?.extendedTextMessage?.text;
}

/** What a content is for the core, or undefined for a signal of the phone. */
function kindOf(content: RawContent | undefined): MessageKind | undefined {
  if (content?.isEdit === true) return "edited";
  if (content?.audioMessage?.ptt === true) return "voice";
  const text = textOf(content);
  if (text !== undefined && text.trim() !== "") return isReadable(text) ? "text" : "unread";
  return content?.isOther === true || content?.audioMessage !== undefined ? "unread" : undefined;
}

/**
 * One raw message as the plugin sees it. `account` is the canonical ID of this account. An edit and what cannot be read are passed on without
 * their words, so that the person gets an answer and nothing is carried out. A forwarded text is passed on as free text, marked as
 * forwarded. A message of a bot is not answered. An echo of the plugin's own part is `own`.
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
  // A private chat has one other person. Words of somebody else in it are nobody's: neither theirs, nor of the person of the chat. One
  // person can have two addresses there, a `@lid` and a phone number, and only the owner's aliases say that they belong together.
  if (chatKind === "private" && !fromMe && sender_id !== chat_id)
    return {
      kind: "ignored",
      reason: isLid(sender_id) || isLid(chat_id) ? "lid_without_alias" : "two_senders",
    };
  const kind = kindOf(raw.message);
  if (kind === undefined) return { kind: "ignored", reason: "signal" };
  const context = contextOf(raw.message);
  // A forwarded text is passed on as free text, marked, and is never a command or an answer to a card (the channel decides that).
  const forwarded = context?.isForwarded === true;
  const message = parseInbound({
    channel: "whatsapp",
    account,
    message_id: id,
    sender_id,
    chat_id,
    chat_kind: chatKind,
    kind,
    text: kind === "text" ? textOf(raw.message) : undefined,
    media_ref: kind === "voice" ? id : undefined,
    forwarded: forwarded ? true : undefined,
    reply_to: context?.stanzaId,
    received_at: new Date(raw.messageTimestamp * 1000).toISOString(),
  });
  const mentioned = (context?.mentionedJid ?? []).some(
    (jid) => canonicalId(jid, aliases) === account,
  );
  return { kind: "message", message, mentioned };
}

/** Whether an ID in its one spelling is a `@lid` that no alias of the owner names. */
const isLid = (id: string): boolean => id.startsWith("lid:");

/**
 * Why a private message is nobody's although its sender may well be the owner, or undefined. Without this word the owner would only see that
 * the phone gets no answers. It names no number: it goes to the log.
 */
function troubleOf(mapped: Mapped): GatewayError | undefined {
  const isUnnamed =
    mapped.kind === "message"
      ? mapped.message.chat_kind === "private" && isLid(mapped.message.chat_id)
      : mapped.kind === "ignored" && mapped.reason === "lid_without_alias";
  if (isUnnamed)
    return new GatewayError(
      "ERR_LID_WITHOUT_ALIAS",
      "a private message came under a @lid address that has no alias, so nobody knows whose it is; if it is yours, write the address into aliases in owner.json",
    );
  if (mapped.kind === "ignored" && mapped.reason === "two_senders")
    return new GatewayError(
      "ERR_TWO_SENDERS",
      "a private message names a sender who is not the person of its chat, so it is nobody's",
    );
  return undefined;
}

/** The address of a chat on the library: a person's number, or a group's ID. */
function jidOf(chat: string): string {
  return chat.startsWith("group:") ? chat.slice("group:".length) : `${chat}@s.whatsapp.net`;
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
/** So many echoes are remembered, the newest ones. The program runs for weeks, and about an older one the account is asked. */
const MOST_ECHOES = 5_000;

/**
 * The channel side of the socket: it sends parts with ids of its own, learns their echoes, and delivers each message of a person to the
 * handlers in order. A handler that fails gets the message again after a short wait, for as long as it takes, and what came later waits
 * behind it: only the disk or the kernel can make it fail. Nothing in a message can, because it has the shape of the core already.
 */
export class SocketTransport implements ChannelTransport {
  readonly traits: ChannelTraits;
  readonly #options: SocketTransportOptions;
  readonly #handlers: Array<(message: InboundMessage) => unknown> = [];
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

  /**
   * A handler that failed gets its message again. A message that has no shape for the core is left out, and so is one whose sender nobody
   * can name. The error of each is told here. Strangers decide how often, so whoever writes it down has to count (`seldomNoted`).
   */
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

  /**
   * Sends the sound of an answer as a voice note, under the ID of its own key. WhatsApp plays only Opus in Ogg as one: another form is refused
   * here, and the caller sends the text.
   */
  async sendSound(
    _channel: string,
    chatId: string,
    key: string,
    audio: Uint8Array,
    mimetype: string,
  ): Promise<DeliveryResult> {
    if (!mimetype.startsWith("audio/ogg")) return "refused";
    // The library takes the sound as a Buffer and as no other kind of bytes.
    const { content, messageId } = markedVoice(key, Buffer.from(audio), mimetype);
    return this.#options.socket.sendMessage(jidOf(chatId), content, { messageId });
  }

  /** Sends a picture with its caption, under the ID of its own key. */
  async sendPicture(
    _channel: string,
    chatId: string,
    key: string,
    { bytes, mimetype }: { readonly bytes: Uint8Array; readonly mimetype: string },
    caption: string,
  ): Promise<DeliveryResult> {
    // The library takes the bytes as a Buffer and as no other kind of them.
    const picture = { bytes: Buffer.from(bytes), mimetype };
    const { content, messageId } = markedPicture(key, picture, caption);
    return this.#options.socket.sendMessage(jidOf(chatId), content, { messageId });
  }

  /** The sound of a voice note, by the reference that its message has. */
  loadNote(reference: string, most: number): Promise<Uint8Array> {
    return this.#options.socket.loadNote(reference, most);
  }

  /** Whether the message with this key is there. The echo of the account is the answer when it came; else the account is asked. */
  async lookup(key: string): Promise<LookupResult> {
    const id = ownIdOf(key);
    if (this.#echoes.has(id)) return "present";
    return this.#options.socket.find(id);
  }

  #take(raw: RawMessage): void {
    let mapped: Mapped;
    try {
      mapped = mapRaw(raw, this.#options.account, this.#options.aliases);
    } catch (error) {
      // The library calls this in the middle of its own work, and an error there would stop that.
      for (const handler of this.#failed) handler(error);
      return;
    }
    if (mapped.kind === "own") {
      this.#echoes.add(mapped.id);
      // The oldest is forgotten first: a set keeps the order in which its members came.
      const [oldest] = this.#echoes;
      if (this.#echoes.size > MOST_ECHOES && oldest !== undefined) this.#echoes.delete(oldest);
      return;
    }
    const trouble = troubleOf(mapped);
    if (trouble !== undefined) for (const handler of this.#failed) handler(trouble);
    if (mapped.kind === "ignored") return;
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
