/**
 * The alerts of the harness's own scheduled jobs (plan §13, R4, R40 to R43). cron decides when a message is due, holds it through the quiet
 * hours and groups it by key: that is cron's `Messages` queue, and nothing here does it again. A job whose `delivery_channel` is `ALERT_TARGET`
 * writes its messages to that target. This pass moves each message that the kernel releases into a reply to the one subscribed destination.
 */
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { REPLY_PREFIX } from "../core/echo.ts";
import type { GatewayEvent } from "../core/gateway.ts";
import { closeRow, enqueueReply, replyKey, waitingRows } from "../core/outbox.ts";
import { alertsSubscription, isSubscribedAt } from "./subscription.ts";

/** The outbox target of cron messages that go to the owner's WhatsApp, when the job names it as its delivery channel. */
export const ALERT_TARGET = "alert/whatsapp";

export interface AlertsOptions {
  readonly kernel: KernelClient;
  readonly appHome: string;
  readonly channel: string;
  readonly clock: Clock;
  readonly note: (event: GatewayEvent) => void;
}

export interface AlertsCount {
  readonly sent: number;
  readonly dropped: number;
}

/** The text of a message of cron: its `text`, or its lines when it is a list. Anything else is not a message this pass can send. */
function textOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { text } = payload as { readonly text?: unknown };
  if (typeof text === "string") return text;
  if (Array.isArray(text) && text.every((line) => typeof line === "string")) return text.join("\n");
  return undefined;
}

/**
 * Sends the alerts that the kernel releases to the subscribed destination. The reply is written under a key of its own, derived from the key of
 * the message, before the message is closed: a pass that stops in between writes no second reply. Without a subscription, or after its end,
 * the message is closed and told as not wanted, and nothing is sent.
 */
export async function passAlerts(options: AlertsOptions): Promise<AlertsCount> {
  const { kernel, appHome, channel, clock, note } = options;
  const subscription = alertsSubscription(appHome);
  let sent = 0;
  let dropped = 0;
  const now = clock.now().getTime();
  for (const row of await waitingRows(kernel, ALERT_TARGET)) {
    // cron holds a message through its quiet hours by writing the end of the hold as `next_retry_utc`. The read of pending rows does not look at
    // that time, so this pass does: a held message stays where it is, neither sent nor closed, until its time has come.
    if (Date.parse(row.next_retry_utc) > now) continue;
    if (subscription === undefined || !isSubscribedAt(subscription, now)) {
      const code = subscription === undefined ? "ERR_NOT_SUBSCRIBED" : "ERR_SUBSCRIPTION_ENDED";
      note({ what: "message_refused", code, detail: row.idempotency_key });
      await closeRow(kernel, row.outbox_id);
      dropped += 1;
      continue;
    }
    const text = textOf(row.payload);
    if (text === undefined) {
      note({ what: "message_unreadable", code: "ERR_ALERT_SHAPE", detail: row.idempotency_key });
      await closeRow(kernel, row.outbox_id);
      dropped += 1;
      continue;
    }
    // The kernel takes the stored secrets out of the text before it is written down, as for any reply.
    const { text: clean } = await kernel.call("trust.redact", { text });
    // `created` is false when an earlier pass wrote this reply and then stopped before closing the alert: the reply is not written twice.
    await enqueueReply(
      kernel,
      {
        channel,
        chat_id: subscription.destination,
        parts: [`${REPLY_PREFIX}${clean}`],
        idempotency_key: replyKey(`alert-${row.idempotency_key}`),
      },
      clock,
    );
    await closeRow(kernel, row.outbox_id);
    sent += 1;
  }
  return { sent, dropped };
}
