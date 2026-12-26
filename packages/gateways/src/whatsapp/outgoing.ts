/**
 * How the plugin marks what it sends, so that the echo of its own part is known (plan H15, R35). A text part carries the answer's prefix. A voice
 * note has no text, so its message id carries the own marker. Both ids come from the key of the part: the same part always has the same id.
 */
import { createHash } from "node:crypto";
import { OWN_ID_PREFIX, REPLY_PREFIX } from "../core/echo.ts";
import { type ChannelTraits, type OutboundMessage, partKey } from "../core/types.ts";

/** What WhatsApp takes in one message, as the channel counts it: characters, and at most this many. */
export const TRAITS: ChannelTraits = { counts: "characters", most: 4_000, settle_ms: 60_000 };

export type OutgoingContent =
  | { readonly text: string }
  | { readonly audio: Uint8Array; readonly ptt: true; readonly mimetype: string };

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
