/** The kernel as the scheduler uses it. */
import { KernelClient } from "@harness/protocol";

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

/** Why jobs have to wait now, as the kernel sees the machine and the person. Empty: they may begin. */
export async function reasonsToWait(call: Call): Promise<readonly string[]> {
  const { machine } = await call("kernel.resource_status", {});
  const { is_on, may_run } = machine.away;
  return [...machine.background_waits_for, ...(is_on && !may_run.includes("cron") ? ["away"] : [])];
}
