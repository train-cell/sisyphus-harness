/**
 * Who may be answered (plan §13 "Authority", H15). The list comes from the configuration that the owner wrote. No text of a
 * message can change it. An unknown sender gets no answer at all, and one counted event without any content.
 */

import { createHash } from "node:crypto";
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import type { InboundMessage } from "./types.ts";

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

export interface ChannelRules {
  /** The IDs of the senders that may be answered. */
  readonly allowed_senders: readonly string[];
  /** Groups are off unless the owner turns them on. */
  readonly groups_enabled: boolean;
  /** The groups that are opted in, one by one. */
  readonly allowed_groups: readonly string[];
  /** The word that a group message needs, to be answered. */
  readonly mention: string;
  /** More replies than this in one minute are refused. */
  readonly max_replies_per_minute: number;
}

export type Refusal =
  | "unknown_channel"
  | "unknown_sender"
  | "group_not_enabled"
  | "group_not_opted_in"
  | "group_needs_mention"
  | "reply_limit";

export type Decision =
  { readonly answer: true } | { readonly answer: false; readonly reason: Refusal };

export class Allowlist {
  readonly #rules: ReadonlyMap<string, ChannelRules>;

  constructor(rules: Readonly<Record<string, ChannelRules>>) {
    // A copy, so that nothing that holds the original can change the list later.
    this.#rules = new Map(
      Object.entries(rules).map(([channel, rule]) => [
        channel,
        Object.freeze({
          ...rule,
          allowed_senders: [...rule.allowed_senders],
          allowed_groups: [...rule.allowed_groups],
        }),
      ]),
    );
  }

  rulesOf(channel: string): ChannelRules | undefined {
    return this.#rules.get(channel);
  }

  decide(message: InboundMessage): Decision {
    const rule = this.#rules.get(message.channel);
    if (rule === undefined) return { answer: false, reason: "unknown_channel" };
    if (!rule.allowed_senders.includes(message.sender_id))
      return { answer: false, reason: "unknown_sender" };
    if (message.chat_kind === "private") return { answer: true };
    if (!rule.groups_enabled) return { answer: false, reason: "group_not_enabled" };
    if (!rule.allowed_groups.includes(message.chat_id))
      return { answer: false, reason: "group_not_opted_in" };
    if (!(message.text ?? "").includes(rule.mention))
      return { answer: false, reason: "group_needs_mention" };
    return { answer: true };
  }
}

/**
 * Writes the one counted event of a refusal. The kernel keeps it as a row of its durable outbox, keyed by a digest of the channel and
 * the message ID, so a second copy of the same message counts once. The row holds the reason and nothing else: no sender, no text
 * and no chat. Nothing is sent for it, so the row is acknowledged at once.
 */
export async function countRefusal(
  kernel: KernelClient,
  message: Pick<InboundMessage, "channel" | "message_id">,
  reason: Refusal,
  clock: Clock,
): Promise<void> {
  const key = `refused:${message.channel}:${digest(message.message_id)}`;
  const { outbox } = await kernel.call("ledger.outbox_enqueue", {
    target: `gateway-refused/${message.channel}`,
    key,
    payload: { reason },
    next_retry_utc: clock.now().toISOString(),
  });
  if (outbox.state === "pending")
    await kernel.call("ledger.outbox_ack", { outbox_id: outbox.outbox_id });
}
