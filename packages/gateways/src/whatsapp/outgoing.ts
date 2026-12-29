/**
 * How the plugin marks what it sends, so that the echo of its own part is known (plan H15, R35). A text part carries the answer's prefix. A voice
 * note has no text, so its message id carries the own marker. Both ids come from the key of the part: the same part always has the same id.
 */
import { createHash } from "node:crypto";
import { OWN_ID_PREFIX, REPLY_PREFIX } from "../core/echo.ts";
import { messageKey } from "../core/inbound.ts";
import { replyKey } from "../core/outbox.ts";
import {
  type ChannelTraits,
  type InboundMessage,
  type OutboundMessage,
  partKey,
} from "../core/types.ts";

/** What WhatsApp takes in one message, as the channel counts it: characters, and at most this many. */
export const TRAITS: ChannelTraits = { counts: "characters", most: 4_000, settle_ms: 60_000 };

export type OutgoingContent =
  | { readonly text: string }
  | { readonly audio: Uint8Array; readonly ptt: true; readonly mimetype: string }
  | {
      readonly image: Uint8Array;
      readonly caption: string;
      readonly mimetype: string;
      readonly jpegThumbnail: string;
    };

export interface MarkedPart {
  readonly content: OutgoingContent;
  /** Chosen by us, so that the echo of the part can be known again. */
  readonly messageId: string;
}

/** The id of the part with this key: the own marker and a short hash of the key. */
export function ownIdOf(key: string): string {
  return `${OWN_ID_PREFIX}${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
}

/** A text part of an answer. The prefix is added when it is missing, so that every text part carries the marker. */
export function markedText(message: OutboundMessage, index: number): MarkedPart {
  const text = message.parts[index] ?? "";
  return {
    content: { text: text.startsWith(REPLY_PREFIX) ? text : `${REPLY_PREFIX}${text}` },
    messageId: ownIdOf(partKey(message, index)),
  };
}

/** A voice note of the answer, for the part with this key. The id carries the marker, since there is no text to carry it. */
export function markedVoice(key: string, audio: Uint8Array, mimetype: string): MarkedPart {
  return { content: { audio, ptt: true, mimetype }, messageId: ownIdOf(key) };
}

/**
 * A picture for the part with this key. Its caption carries the prefix of an answer, and its id the marker. The library makes a small picture of
 * its own when it gets none, and writes the whole one into the temporary folder of the computer for that (`prepareWAMessageMedia` and
 * `encryptedStream` of Baileys 7.3.0). So it gets an empty one, and only the encrypted picture is ever in a file.
 */
export function markedPicture(
  key: string,
  { bytes, mimetype }: { readonly bytes: Uint8Array; readonly mimetype: string },
  caption: string,
): MarkedPart {
  const content = { image: bytes, caption, mimetype, jpegThumbnail: "" };
  return { content, messageId: ownIdOf(key) };
}

/**
 * A reply on which something stands later: the lines before a yes, or a question. Its words are in its key, so what the channel says about this
 * key is about these very words, also when the same message was answered in other words before a stop.
 */
export interface BoundReply {
  readonly text: string;
  readonly key: string;
}

/** The key of a reply with its words in it. `mark` keeps two kinds of reply to one message apart. */
export function wordsKey(mark: "h" | "w", message: InboundMessage, text: string): string {
  const words = createHash("sha256").update(text).digest("hex").slice(0, 12);
  return replyKey(`${mark}${words}${messageKey(message)}`);
}

export const boundReply = (message: InboundMessage, text: string): BoundReply => ({
  text,
  key: wordsKey("w", message, text),
});

/** The key of a reply, from the key of one of its parts. The owner's word to send it again puts the number of the attempt behind it. */
export const replyKeyOf = (part: string): string => part.replace(/(?:-a\d+)?\/\d+$/u, "");
