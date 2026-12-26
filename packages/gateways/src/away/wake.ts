/**
 * What happens after a sleep, in this order (plan §13, docs/guides/AWAY.md): the channel is reached again (`reconnect`), then the outbox
 * worker takes its pass over the waiting replies. A reply whose answer was lost before the sleep is looked up by the worker, and it is
 * sent again only when the channel says that it is not there. Two wakes that come while one recovery runs share that recovery.
 */
import type { Clock } from "@harness/cron";
import type { ChannelTransport } from "../core/types.ts";
import type { OutboxWorker, PassReport } from "../core/worker.ts";
import { type Reconnected, reconnect } from "./reconnect.ts";

/** Nobody sends this key. A channel that is up answers `absent` for it. */
const PROBE_KEY = "gateway-wake-probe";
const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 60_000;
const TRIES = 8;

export interface WakeOptions {
  readonly transport: ChannelTransport;
  readonly worker: OutboxWorker;
  readonly clock: Clock;
  readonly wait: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly tries?: number;
}

export interface WakeReport {
  readonly slept_ms: number;
  readonly reconnected: Reconnected;
  /**
   * Null when the channel was not reached after all tries. Nothing tries again by itself: the replies wait for the next wake, or for the next
   * pass of the channel's own loop when there is one. The daemon has no channel running yet, so nothing does it in the daemon.
   */
  readonly pass: PassReport | null;
}

export class WakeRecovery {
  readonly #options: WakeOptions;
  #running: Promise<WakeReport> | undefined;

  constructor(options: WakeOptions) {
    this.#options = options;
  }

  /** Recovers from a sleep of `slept_ms`. A wake while a recovery runs gets the same answer and does nothing twice. */
  wake(slept_ms: number): Promise<WakeReport> {
    this.#running ??= this.#recover(slept_ms).finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #recover(slept_ms: number): Promise<WakeReport> {
    const { transport, worker, wait, random, tries = TRIES } = this.#options;
    const reconnected = await reconnect({
      transport,
      wait,
      probeKey: PROBE_KEY,
      tries,
      firstMs: FIRST_PAUSE_MS,
      mostMs: LONGEST_PAUSE_MS,
      random,
    });
    if (!reconnected.connected) return { slept_ms, reconnected, pass: null };
    return { slept_ms, reconnected, pass: await worker.drain() };
  }
}
