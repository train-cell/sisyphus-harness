/**
 * The outbox worker (plan Appendix A "Recovery protocol", §13 "after sleep: check unconfirmed deliveries before sending again").
 *
 * For each reply, in the order it was written, the worker first asks the channel whether each part is already there. A part that is
 * there is not sent again. A part that the channel says is absent is sent. A part that the channel cannot tell about is not sent: the
 * owner is asked instead. A reply is acknowledged only when every part is known to be at the channel. A kill at any point therefore
 * loses nothing, because the next run starts with the lookup, and doubles nothing, because a part that arrived is never sent again.
 *
 * The lease is a kernel lock held by this connection. A killed worker's connection ends, and the kernel releases the lock.
 */
import type { Clock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "./errors.ts";
import { askOwner, targetOf } from "./outbox.ts";
import {
  type ChannelTransport,
  type LookupResult,
  type OutboundMessage,
  parseOutbound,
  partKey,
} from "./types.ts";

export interface WorkerOptions {
  readonly kernel: KernelClient;
  readonly transport: ChannelTransport;
  readonly channel: string;
  /** The name of this worker in the lease. */
  readonly owner: string;
  readonly clock: Clock;
  /** A test passes a hook that may end the process at a named point. Production passes nothing. */
  readonly at?: (point: string) => void;
  /** How long a lease request waits for a worker that holds it now. */
  readonly leaseWaitMs?: number;
}

export interface PassReport {
  /** Replies acknowledged in this pass. */
  readonly acked: number;
  /** Parts sent in this pass. */
  readonly sent: number;
  /** Questions that were written for the owner in this pass. */
  readonly asked: number;
  /** True when the channel did not answer at all. Nothing was sent then. */
  readonly down: boolean;
}

const NONE: PassReport = { acked: 0, sent: 0, asked: 0, down: false };

export class OutboxWorker {
  readonly #options: WorkerOptions;

  constructor(options: WorkerOptions) {
    this.#options = options;
  }

  /** Takes the lease of this channel. It waits for a worker that holds it now, and fails when that does not end in time. */
  async takeLease(): Promise<void> {
    const { kernel, channel, owner } = this.#options;
    await kernel.call("guards.acquire_lock", {
      locks: [{ kind: "resource", name: `gateway-outbox/${channel}` }],
      owner,
      wait_ms: this.#options.leaseWaitMs ?? 30_000,
    });
  }

  /** Runs passes until one of them acknowledges nothing, or the channel is down. The rest waits for the next run. */
  async drain(): Promise<PassReport> {
    let total = { ...NONE };
    for (;;) {
      const pass = await this.pass();
      total = {
        acked: total.acked + pass.acked,
        sent: total.sent + pass.sent,
        asked: total.asked + pass.asked,
        down: pass.down,
      };
      if (pass.down || pass.acked === 0) return total;
    }
  }

  /** One pass over the waiting replies of this channel, oldest first. */
  async pass(): Promise<PassReport> {
    const { kernel, transport, channel, clock } = this.#options;
    const at = this.#options.at ?? (() => undefined);
    const rows = await kernel.call("ledger.outbox_pending", {
      target: targetOf(channel),
      limit: 200,
    });
    // A chat with an unsure reply waits: nothing after it in that chat may go out first.
    const stuck = new Set<string>();
    let acked = 0;
    let sent = 0;
    let asked = 0;
    for (const row of rows) {
      let reply: OutboundMessage;
      try {
        reply = parseOutbound(row.payload);
      } catch {
        // A reply that cannot be read is never sent. The owner is asked, and the row stays where it is.
        // intentionally ignored: the question says that the reply is malformed, which is all the owner needs.
        if (
          await askOwner(
            kernel,
            { channel, chat_id: "", key: row.idempotency_key },
            "malformed",
            clock,
          )
        )
          asked += 1;
        continue;
      }
      if (stuck.has(reply.chat_id)) continue;
      at("gateway.send.before-lookup");
      let whole = true;
      for (let index = 0; index < reply.parts.length; index += 1) {
        const key = partKey(reply, index);
        let state: LookupResult;
        try {
          state = await transport.lookup(key);
        } catch (error) {
          if (error instanceof GatewayError && error.code === "ERR_CHANNEL_DOWN")
            return { acked, sent, asked, down: true };
          throw error;
        }
        if (state === "present") continue;
        if (state === "unknown") {
          if (
            await askOwner(
              kernel,
              { channel, chat_id: reply.chat_id, key: reply.idempotency_key },
              "unsure_delivery",
              clock,
            )
          )
            asked += 1;
          whole = false;
          break;
        }
        at("gateway.send.before-send");
        const result = await transport.send(reply, index);
        at("gateway.send.after-send");
        if (result === "delivered") {
          sent += 1;
          continue;
        }
        if (
          result === "refused" &&
          (await askOwner(
            kernel,
            { channel, chat_id: reply.chat_id, key: reply.idempotency_key },
            "refused",
            clock,
          ))
        )
          asked += 1;
        // An unsure part is looked up first at the next pass, so the chat waits for it.
        whole = false;
        break;
      }
      if (!whole) {
        stuck.add(reply.chat_id);
        continue;
      }
      at("gateway.send.before-ack");
      await kernel.call("ledger.outbox_ack", { outbox_id: row.outbox_id });
      acked += 1;
    }
    return { acked, sent, asked, down: false };
  }
}
