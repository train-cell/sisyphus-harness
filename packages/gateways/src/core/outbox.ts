/**
 * The rows of the kernel's durable outbox that belong to a channel (plan Appendix A "durable_outbox"). A reply waits there until a worker
 * has seen it arrive at its channel.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { OWN_ID_PREFIX } from "./echo.ts";
import { GatewayError } from "./errors.ts";
import type { OutboundMessage } from "./types.ts";

export type Row = Awaited<ReturnType<typeof pageOf>>[number];

const PAGE = 200;

/** The outbox target of the replies of one channel. A worker of that channel takes its rows, in order. */
export const targetOf = (channel: string): string => `gateway/${channel}`;

/** A reply key starts with the own marker, so that its echo is recognized (plan H15). */
export function replyKey(name: string): string {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name))
    throw new GatewayError(
      "ERR_REPLY_KEY",
      "a reply name has letters, digits, dots, dashes or underscores only",
    );
  return `${OWN_ID_PREFIX}${name}`;
}

const pageOf = (kernel: KernelClient, target: string, after: string | undefined) =>
  kernel.call("ledger.outbox_pending", {
    target,
    limit: PAGE,
    ...(after === undefined ? {} : { after }),
  });

/** All rows that wait for a target, oldest first. Some wait for days, for example for a person, and must not hide the ones behind them. */
export async function waitingRows(kernel: KernelClient, target: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (;;) {
    const page = await pageOf(kernel, target, rows.at(-1)?.outbox_id);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** Closes a row. Somebody who was faster has done the same, and that is no error. */
export async function closeRow(kernel: KernelClient, outboxId: string): Promise<void> {
  try {
    await kernel.call("ledger.outbox_ack", { outbox_id: outboxId });
  } catch (error) {
    // intentionally ignored: the row is closed already. Any other failure goes to the caller.
    if (!(error instanceof KernelError) || error.code !== "ERR_INVALID_TRANSITION") throw error;
  }
}

/** Puts a reply into the outbox. The same key again is the same reply: nothing is written twice. */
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
