/**
 * Own messages and echoes are never answered (plan H15). An echo is recognized in three ways: the sender is our own account,
 * the message ID carries the marker of our own keys, or the text starts with the reply marker that the harness puts in front of
 * its answers.
 */
import type { InboundMessage } from "./types.ts";

/** Every message ID that the harness makes for a part starts with this. */
export const OWN_ID_PREFIX = "hx-";
/** Every answer of the harness starts with this text. */
export const REPLY_PREFIX = "🤖 ";

export function isOwnEcho(message: InboundMessage, account: string): boolean {
  return (
    message.sender_id === account ||
    message.message_id.startsWith(OWN_ID_PREFIX) ||
    (message.text ?? "").startsWith(REPLY_PREFIX)
  );
}
