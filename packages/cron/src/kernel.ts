/** The kernel as the scheduler uses it. */
import { setTimeout as sleep } from "node:timers/promises";
import { KernelClient, KernelError } from "@harness/protocol";

export type Call = KernelClient["call"];

export const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "ERR_INTERNAL";
};

/**
 * A connection that comes back. The client of the protocol connects again after a lost connection, but it stops for good when a lease
 * is stale. Here that means only that another scheduler has one of the jobs, so the next call opens a new connection.
 */
export class KernelLink {
  readonly #connect: () => Promise<KernelClient>;
  #client: Promise<KernelClient> | undefined;
  #isClosed = false;

  constructor(connect: () => Promise<KernelClient>) {
    this.#connect = connect;
  }

  static at(appHome: string): KernelLink {
    return new KernelLink(() => KernelClient.connect({ appHome, as: "system" }));
  }

  readonly call: Call = async (method, params, options) => {
    if (this.#isClosed) throw new Error("the scheduler has stopped");
    this.#client ??= this.#connect();
    const own = this.#client;
    try {
      const client = await own;
      return await client.call(method, params, options);
    } catch (error) {
      // intentionally ignored: the caller gets the error of the call below
      const client = await own.catch(() => undefined);
      const isLost = client === undefined || codeOf(error) === "ERR_STALE_LEASE";
      if (isLost && this.#client === own) {
        client?.close();
        this.#client = undefined;
      }
      throw error;
    }
  };

  async close(): Promise<void> {
    this.#isClosed = true;
    // intentionally ignored: a connection that was never made needs no end
    const client = await this.#client?.catch(() => undefined);
    client?.close();
  }
}

/** The kernel was away. That says nothing about what it was asked. */
const AWAY = new Set([
  "ERR_KERNEL_NOT_RUNNING",
  "ERR_CONNECTION_LOST",
  "ERR_CONNECT",
  "ERR_DEADLINE",
]);

/**
 * What the kernel cannot do now and can do later: its disk is full, somebody else is at the same place, or it has no room. `retry` of an error does not
 * say it: it is `safe` for everything that was never sent, also for words that no kernel will ever take.
 */
const LATER = new Set([
  "ERR_INTERNAL",
  "ERR_LOW_DISK",
  "ERR_LOCKED",
  "ERR_CLOSED",
  "ERR_TOO_MANY_CLIENTS",
  "ERR_PAUSED",
  "ERR_COOLDOWN",
]);

/** Whether the same words may be taken at another time. Otherwise the kernel refuses them for good, or a mistake of ours keeps them back. */
export const mayPass = (error: unknown): boolean =>
  error instanceof KernelError && (AWAY.has(error.code) || LATER.has(error.code));

/** Asks again until the kernel is back, however long that takes. `over`: nobody wants to know it any more. */
export function patient(call: Call, over: AbortSignal): Call {
  return async (method, params, options) => {
    for (let pause = 100; ; pause = Math.min(pause * 2, 5_000)) {
      try {
        return await call(method, params, options);
      } catch (error) {
        if (over.aborted || !AWAY.has(codeOf(error))) throw error;
      }
      await sleep(pause, undefined, { signal: over });
    }
  };
}

/** Why jobs have to wait now, as the kernel sees the machine and the person. Empty: they may begin. */
export async function reasonsToWait(call: Call): Promise<readonly string[]> {
  const { machine } = await call("kernel.resource_status", {});
  const { is_on, may_run } = machine.away;
  return [...machine.background_waits_for, ...(is_on && !may_run.includes("cron") ? ["away"] : [])];
}
