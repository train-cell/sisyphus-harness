/**
 * What is known about the sending of each part. It is written before a part goes out and after the channel has said something, so a program
 * that was killed in between leaves behind that nobody knows whether the part arrived. Each attempt can be begun once, whoever tries it: two
 * programs never send the same attempt.
 *
 * The rows wait in the outbox for as long as their reply does. No worker sends them: their target is no channel.
 */
import type { Clock } from "@harness/cron";
import type { JsonValue, KernelClient } from "@harness/protocol";
import { closeRow, waitingRows } from "./outbox.ts";

/**
 * `begun`: it goes out, and nothing more is known. `delivered`: it is there. `gone`: it did not arrive and never will. `refused`: the channel
 * does not take it. `again`: the owner wants it to be sent once more.
 */
export type Step = "begun" | "delivered" | "gone" | "refused" | "again";
export interface Known {
  /** The last attempt. 0 when the part was never sent. */
  readonly attempt: number;
  readonly step: Step | "never";
}
interface StepRow {
  readonly outbox_id: string;
  readonly reply_key: string;
  readonly index: number;
  readonly attempt: number;
  readonly step: Step;
}

/** What was said later counts more: a late answer of the channel can say "delivered" after everything else. */
const WEIGHT: Readonly<Record<Step, number>> = {
  begun: 0,
  refused: 1,
  gone: 2,
  again: 2,
  delivered: 3,
};
const isStep = (value: unknown): value is Step =>
  typeof value === "string" && Object.hasOwn(WEIGHT, value);

const triesOf = (channel: string): string => `gateway-try/${channel}`;

export class Attempts {
  readonly #kernel: KernelClient;
  readonly #channel: string;
  readonly #clock: Clock;
  #rows: StepRow[] = [];

  constructor(kernel: KernelClient, channel: string, clock: Clock) {
    this.#kernel = kernel;
    this.#channel = channel;
    this.#clock = clock;
  }

  /** Reads what is known, and forgets what belongs to replies that no longer wait. */
  async read(waiting: ReadonlySet<string>): Promise<void> {
    const rows = (await waitingRows(this.#kernel, triesOf(this.#channel))).map((row) => ({
      outbox_id: row.outbox_id,
      step: stepOf(row.payload),
    }));
    this.#rows = [];
    for (const { outbox_id, step } of rows) {
      if (step !== undefined && waiting.has(step.reply_key))
        this.#rows.push({ ...step, outbox_id });
      else await closeRow(this.#kernel, outbox_id);
    }
  }

  of(replyKey: string, index: number): Known {
    let best: Known = { attempt: 0, step: "never" };
    for (const row of this.#rows) {
      if (row.reply_key !== replyKey || row.index !== index) continue;
      const weight = best.step === "never" ? -1 : WEIGHT[best.step];
      const isLater = row.attempt > best.attempt;
      if (isLater || (row.attempt === best.attempt && WEIGHT[row.step] > weight))
        best = { attempt: row.attempt, step: row.step };
    }
    return best;
  }

  /**
   * True when the owner has said `again` to an attempt before `attempt`. From then on the attempt goes out under an ID of its own: the
   * channel keeps one message for one ID, so a re-send under the old ID would be refused as taken.
   */
  againBefore(replyKey: string, index: number, attempt: number): boolean {
    return this.#rows.some(
      (row) =>
        row.reply_key === replyKey &&
        row.index === index &&
        row.step === "again" &&
        row.attempt < attempt,
    );
  }

  /** Writes a step down. False when it was there already: then somebody else has begun this attempt, and it is not ours. */
  async write(replyKey: string, index: number, attempt: number, step: Step): Promise<boolean> {
    const about = { reply_key: replyKey, index, attempt, step };
    const { outbox, created } = await this.#kernel.call("ledger.outbox_enqueue", {
      target: triesOf(this.#channel),
      key: `try:${replyKey}:${index}:${attempt}:${step}`,
      payload: about,
      next_retry_utc: this.#clock.now().toISOString(),
    });
    if (outbox.state === "pending" && !this.#rows.some((row) => row.outbox_id === outbox.outbox_id))
      this.#rows.push({ ...about, outbox_id: outbox.outbox_id });
    return created;
  }

  /** The reply is done, so nobody asks about its parts again. */
  async forget(replyKey: string): Promise<void> {
    const own = this.#rows.filter((row) => row.reply_key === replyKey);
    for (const row of own) await closeRow(this.#kernel, row.outbox_id);
    this.#rows = this.#rows.filter((row) => row.reply_key !== replyKey);
  }
}

function stepOf(payload: JsonValue): Omit<StepRow, "outbox_id"> | undefined {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const { reply_key, index, attempt, step } = payload as Record<string, JsonValue>;
  if (typeof reply_key !== "string" || !isStep(step)) return undefined;
  if (typeof index !== "number" || typeof attempt !== "number") return undefined;
  return { reply_key, index, attempt, step };
}
