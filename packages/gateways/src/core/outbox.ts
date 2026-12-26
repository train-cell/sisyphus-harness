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

/** So many of the longest messages that a channel may bring fit into one line of the kernel. */
const PAGE = 30;
/** How many rows of a target fitted, where a whole page did not. The kernel keeps each answer that is too large, so it is not asked for twice. */
const fitting = new WeakMap<KernelClient, Map<string, number>>();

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

const pageOf = (kernel: KernelClient, target: string, limit: number, after: string | undefined) =>
  kernel.call("ledger.outbox_pending", {
    target,
    limit,
    ...(after === undefined ? {} : { after }),
  });

/**
 * All rows that wait for a target, oldest first. Some wait for days, for example for a person, and must not hide the ones behind them. Long
 * rows come in smaller pages. One row always fits: the kernel takes none that it could not give back.
 */
export async function waitingRows(kernel: KernelClient, target: string): Promise<Row[]> {
  const known = fitting.get(kernel) ?? new Map<string, number>();
  fitting.set(kernel, known);
  let limit = known.get(target) ?? PAGE;
  const rows: Row[] = [];
  for (;;) {
    let page: Row[];
    try {
      page = await pageOf(kernel, target, limit, rows.at(-1)?.outbox_id);
    } catch (error) {
      if (!(error instanceof KernelError) || error.code !== "ERR_REPLY_TOO_LARGE" || limit === 1)
        throw error;
      limit = Math.floor(limit / 2);
      known.set(target, limit);
      continue;
    }
    rows.push(...page);
    if (page.length === limit) continue;
    // Now all of them fit into one page, so the long ones are gone.
    if (rows.length < limit) known.delete(target);
    return rows;
  }
}

/**
 * The rows of a target that are due: the time of their next attempt has come. A row that is written with a later time waits, and the rows
 * behind it are still read. The kernel does not look at that time, so the read does (cron holds a message through its quiet hours so).
 * Only for a target whose writer chooses that time. Everything else is written with the time of the moment, and a clock that is set back
 * would hide it for hours: a message, a question or an answer is read with `waitingRows`.
 */
export async function dueRows(kernel: KernelClient, target: string, clock: Clock): Promise<Row[]> {
  const now = clock.now().getTime();
  return (await waitingRows(kernel, target)).filter((row) => Date.parse(row.next_retry_utc) <= now);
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
