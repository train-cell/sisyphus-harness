/**
 * The messages that wait to be answered (plan §13: "double delivery" happens, and so does a crash). A message is written down whole before
 * the channel hears that it was taken, and it is closed only when its answer is in the outbox. So a copy changes nothing, and a stop at any
 * point loses nothing.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { digestOf } from "./digest.ts";
import { waitingRows } from "./outbox.ts";
import { type InboundMessage, parseInbound } from "./types.ts";

const inboundOf = (channel: string): string => `inbound/${channel}`;

/** The number of a message means something only in its chat: two chats can both have a message 5. */
export const messageKey = (message: InboundMessage): string =>
  digestOf(message.channel, message.account, message.chat_id, message.message_id);

/** Writes a message down. False when it was there already. */
export async function keepMessage(
  kernel: KernelClient,
  message: InboundMessage,
  clock: Clock,
): Promise<boolean> {
  try {
    const { created } = await kernel.call("ledger.outbox_enqueue", {
      target: inboundOf(message.channel),
      key: `in:${messageKey(message)}`,
      payload: { ...message },
      next_retry_utc: clock.now().toISOString(),
    });
    return created;
  } catch (error) {
    // intentionally ignored: the same message came with another time or was edited. The first one counts, as for any copy.
    if (error instanceof KernelError && error.code === "ERR_COMMAND_CONFLICT") return false;
    throw error;
  }
}

export interface WaitingMessage {
  readonly outbox_id: string;
  readonly message: InboundMessage;
}

/** The messages of a channel that have no answer yet, oldest first. They were checked when they were written down. */
export async function waitingMessages(
  kernel: KernelClient,
  channel: string,
): Promise<WaitingMessage[]> {
  const rows = await waitingRows(kernel, inboundOf(channel));
  return rows.map((row) => ({ outbox_id: row.outbox_id, message: parseInbound(row.payload) }));
}
