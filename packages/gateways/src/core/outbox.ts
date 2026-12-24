/**
 * Writes into the kernel's durable outbox (plan Appendix A "durable_outbox"). A reply waits there until a worker has seen it arrive at
 * its channel. Questions for the owner wait there too, and a question is asked once for each message, however often it is tried.
 */
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { OWN_ID_PREFIX } from "./echo.ts";
import { GatewayError } from "./errors.ts";
import type { OutboundMessage } from "./types.ts";

/** The outbox target of the replies of one channel. A worker of that channel takes its rows, in order. */
export const targetOf = (channel: string): string => `gateway/${channel}`;
/** The outbox target of the questions that the owner must answer. */
export const QUESTIONS = "owner/question";

/** A reply key starts with the own marker, so that its echo is recognized (plan H15). */
export function replyKey(name: string): string {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name))
    throw new GatewayError(
      "ERR_REPLY_KEY",
      "a reply name has letters, digits, dots, dashes or underscores only",
    );
  return `${OWN_ID_PREFIX}${name}`;
}

/** Puts a reply into the outbox. The same key again is the same reply: the first answer is returned, and nothing is written twice. */
export async function enqueueReply(
  kernel: KernelClient,
  message: OutboundMessage,
  clock: Clock,
): Promise<boolean> {
  if (!message.idempotency_key.startsWith(OWN_ID_PREFIX))
    throw new GatewayError("ERR_REPLY_KEY", "a reply key has to start with the own marker");
  const { created } = await kernel.call("ledger.outbox_enqueue", {
    target: targetOf(message.channel),
    key: message.idempotency_key,
    payload: { ...message, parts: [...message.parts] },
    next_retry_utc: clock.now().toISOString(),
  });
  return created;
}

/** Asks the owner one question about a reply. The question goes once, however often the worker meets the reply. */
export async function askOwner(
  kernel: KernelClient,
  reply: { readonly channel: string; readonly chat_id: string; readonly key: string },
  reason:
    | "unsure_delivery"
    | "refused"
    | "malformed"
    | "no_project"
    | "two_projects_one_name"
    | "unsure",
  clock: Clock,
): Promise<boolean> {
  const { created } = await kernel.call("ledger.outbox_enqueue", {
    target: QUESTIONS,
    key: `ask:${reply.key}`,
    payload: { reason, channel: reply.channel, chat_id: reply.chat_id, reply_key: reply.key },
    next_retry_utc: clock.now().toISOString(),
  });
  return created;
}
