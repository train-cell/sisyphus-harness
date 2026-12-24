/**
 * Accepts an inbound message once (plan §13: "double delivery" happens, and a reply must not be made twice). The kernel's outbox key of
 * the channel and the digest of the message ID is the record. It survives a restart of the kernel.
 */
import { createHash } from "node:crypto";
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import type { InboundMessage } from "./types.ts";

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** True when this is the first time the message is seen. Any later copy returns false and changes nothing. */
export async function acceptOnce(
  kernel: KernelClient,
  message: InboundMessage,
  clock: Clock,
): Promise<boolean> {
  const { outbox, created } = await kernel.call("ledger.outbox_enqueue", {
    target: `inbound/${message.channel}`,
    key: `in:${message.channel}:${digest(message.message_id)}`,
    payload: {},
    next_retry_utc: clock.now().toISOString(),
  });
  if (created) await kernel.call("ledger.outbox_ack", { outbox_id: outbox.outbox_id });
  return created;
}
