/**
 * The right to work for a channel. One program at a time handles its messages and sends its replies. It is a lock of the kernel that lives
 * as long as the connection: a program that was killed holds nothing. The client connects again by itself after a new start of the kernel,
 * and then the lock is gone although nothing has failed. So the lease is asked for again before each step.
 */
import { type KernelClient, KernelError } from "@harness/protocol";

export interface LeaseOptions {
  readonly kernel: KernelClient;
  readonly channel: string;
  /** The name of this program in the lock. */
  readonly owner: string;
}

export class Lease {
  readonly #options: LeaseOptions;
  /** Goes up each time the lock was really taken, so it names one stretch without a gap. */
  #turn = 0;

  constructor(options: LeaseOptions) {
    this.#options = options;
  }

  /** Takes the lease, or keeps it, and names this turn. Null when another program holds it and does not let go in time. */
  async take(waitMs = 0): Promise<number | null> {
    return (await this.#ask(waitMs)) ? this.#turn : null;
  }

  /**
   * Whether the lease was held without a gap since that turn began. After a gap another program may have worked, so whatever was read before
   * is old. The caller then stops and begins again from what the kernel has now.
   */
  async holds(turn: number): Promise<boolean> {
    return (await this.#ask(0)) && this.#turn === turn;
  }

  async release(): Promise<void> {
    const { owner } = this.#options;
    await this.#options.kernel.call("guards.release_lock", { locks: this.#locks(), owner });
  }

  #locks(): { kind: "resource"; name: string }[] {
    return [{ kind: "resource", name: `gateway/${this.#options.channel}` }];
  }

  async #ask(waitMs: number): Promise<boolean> {
    const { kernel, owner } = this.#options;
    try {
      const { is_new } = await kernel.call("guards.acquire_lock", {
        locks: this.#locks(),
        owner,
        wait_ms: waitMs,
      });
      if (is_new) this.#turn += 1;
      return true;
    } catch (error) {
      if (error instanceof KernelError && error.code === "ERR_LOCKED") return false;
      throw error;
    }
  }
}
