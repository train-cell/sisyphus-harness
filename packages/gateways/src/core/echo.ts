/**
 * What the harness has sent comes back from many channels, and is never answered (plan H15: "own messages are recognized by message ID and by
 * a reply prefix"). The account says nothing: the owner can use the one that the harness is connected to, and writes to themself there.
 */
import type { InboundMessage } from "./types.ts";

/** Every message ID that the harness makes for a part starts with this. */
export const OWN_ID_PREFIX = "hx-";
/** Every answer of the harness starts with this text. */
export const REPLY_PREFIX = "🤖 ";

export function isOwnEcho(message: InboundMessage): boolean {
  return (
    message.message_id.startsWith(OWN_ID_PREFIX) || (message.text ?? "").startsWith(REPLY_PREFIX)
  );
}
