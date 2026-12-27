/**
 * The messages that the channel looks at before the core does: the commands, the voice notes and the reminders of an allowed person (plan
 * §13: "double delivery" happens, and so does a crash). Each one is written down before the channel hears that it was taken, in a lane of its
 * own beside the one of the core, and its row is closed only when its answer is in the outbox or the core has the message. So a stop at any
 * point loses none, a copy of one that is done changes nothing, and a command never waits behind a run of the core.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import type { GatewayEvent } from "../core/gateway.ts";
import { keepMessage, messageKey, waitingMessages } from "../core/inbound.ts";
import type { Lease } from "../core/lease.ts";
import { closeRow } from "../core/outbox.ts";
import type { InboundMessage } from "../core/types.ts";

/** The name of the lane in the outbox of the kernel. */
export const LANE = "first";
/** A message that fails so often gets a last answer that says so: the ones behind it have waited long enough. */
const MOST_FAILURES = 3;
/** So long an end waits for the message that is being handled. */
const CLOSE_WAIT_MS = 5_000;

export interface LaneOptions {
  readonly kernel: KernelClient;
  readonly channel: string;
  readonly lease: Lease;
  readonly clock: Clock;
  readonly note: (event: GatewayEvent) => void;
  /** The pause between two looks at what waits. A new message is looked at without a pause. */
  readonly pauseMs: number;
  /**
   * Does everything for one message, which was written down at `keptMs`. When it is done, the message counts as answered. It may be called again
   * after a stop.
   */
  readonly handle: (message: InboundMessage, keptMs: number) => Promise<void>;
  /** The last answer to a message that has failed too often. */
  readonly giveUp: (message: InboundMessage) => Promise<void>;
}

/** True for an error that says nothing about the message: the kernel gave no answer, or the replies of this minute are used up. */
export const isForLater = (error: unknown): boolean =>
  (error instanceof KernelError && error.outcome !== "answered") ||
  (error instanceof GatewayError && error.code === "ERR_REPLY_LIMIT");

export class Lane {
  readonly #options: LaneOptions;
  readonly #failures = new Map<string, number>();
  readonly #unreadable = new Set<string>();
  #isClosed = false;
  #isWoken = false;
  #wake = (): void => undefined;
  #loop: Promise<void> = Promise.resolve();

  constructor(options: LaneOptions) {
    this.#options = options;
  }

  /** Writes the message down. When this returns, the message is on the disk and will be handled. A copy is written once. */
  async keep(message: InboundMessage): Promise<void> {
    const { kernel, clock } = this.#options;
    if (!(await keepMessage(kernel, message, clock, LANE))) return;
    this.#isWoken = true;
    this.#wake();
  }

  /** Begins with what waits, also from before a stop, one message at a time and the oldest first. */
  start(): void {
    this.#loop = this.#run();
  }

  /**
   * Ends after the message that is being handled, but does not wait for one that hangs, for example on a sound that does not come. A message
   * that is not done stays, and the next start takes it up.
   */
  async close(): Promise<void> {
    this.#isClosed = true;
    this.#wake();
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((done) => {
      timer = setTimeout(done, CLOSE_WAIT_MS);
    });
    await Promise.race([this.#loop, limit]);
    clearTimeout(timer);
  }

  async #run(): Promise<void> {
    while (!this.#isClosed) {
      this.#isWoken = false;
      try {
        await this.#pass();
      } catch (error) {
        this.#tell("loop_failed", error);
      }
      await this.#pause();
    }
  }

  async #pass(): Promise<void> {
    const { kernel, channel, lease } = this.#options;
    if ((await lease.take()) === null) return;
    const unreadable = (row: string, error: GatewayError): void => {
      if (this.#unreadable.has(row)) return;
      this.#unreadable.add(row);
      this.#options.note({
        what: "message_unreadable",
        code: error.code,
        detail: `${row}: ${error.message}`,
      });
    };
    const waiting = await waitingMessages(kernel, channel, unreadable, LANE);
    for (const { outbox_id, message, kept_ms } of waiting) {
      if (this.#isClosed || (await lease.take()) === null) return;
      // The ones behind it wait: a yes means the question before it.
      if (!(await this.#isDone(message, kept_ms))) return;
      await closeRow(kernel, outbox_id);
      this.#failures.delete(messageKey(message));
    }
  }

  async #isDone(message: InboundMessage, keptMs: number): Promise<boolean> {
    const { handle, giveUp, note } = this.#options;
    const key = messageKey(message);
    try {
      if ((this.#failures.get(key) ?? 0) >= MOST_FAILURES) {
        await giveUp(message);
        note({ what: "message_given_up", code: "ERR_ANSWER", detail: key });
      } else await handle(message, keptMs);
      return true;
    } catch (error) {
      if (this.#isClosed) return false;
      if (!isForLater(error)) this.#failures.set(key, (this.#failures.get(key) ?? 0) + 1);
      // The limit of the minute is told by the one who keeps it, and once.
      if (!(error instanceof GatewayError && error.code === "ERR_REPLY_LIMIT"))
        this.#tell("answer_failed", error);
      return false;
    }
  }

  #tell(what: GatewayEvent["what"], error: unknown): void {
    const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_ANSWER";
    const detail = error instanceof Error ? error.message : String(error);
    this.#options.note({ what, code, detail });
  }

  #pause(): Promise<void> {
    return new Promise((done) => {
      if (this.#isWoken || this.#isClosed) return done();
      const end = (): void => {
        clearTimeout(timer);
        this.#wake = () => undefined;
        done();
      };
      const timer = setTimeout(end, this.#options.pauseMs);
      this.#wake = end;
    });
  }
}
