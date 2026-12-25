/**
 * The outbox worker (plan Appendix A "Recovery protocol", §13 "after sleep: check unconfirmed deliveries before sending again").
 *
 * For each reply, in the order in which it was written, each part goes this way: the channel is asked whether the part is there, the
 * attempt is written down, and only then is the part sent. So after a kill at any point the next worker knows which parts may be on their
 * way. Such a part is not sent again before the channel has said that it is not there, and so long after the attempt that it cannot come
 * any more. When the channel cannot tell, the owner is asked and the chat waits: a second copy cannot be taken back. A reply is closed when
 * each of its parts is known to be at the channel, or when the owner has said so.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { Attempts } from "./attempts.ts";
import { GatewayError } from "./errors.ts";
import type { Lease } from "./lease.ts";
import { closeRow, type Row, targetOf, waitingRows } from "./outbox.ts";
import {
  askOwner,
  type GivenAnswer,
  givenAnswers,
  type OpenQuestion,
  openQuestions,
  type QuestionReason,
} from "./questions.ts";
import { type ChannelTransport, type OutboundMessage, parseOutbound, partKey } from "./types.ts";

export interface WorkerOptions {
  readonly kernel: KernelClient;
  readonly transport: ChannelTransport;
  readonly channel: string;
  readonly lease: Lease;
  readonly clock: Clock;
  /** A test passes a hook that may end the process at a named point. Production passes nothing. */
  readonly at?: (point: string) => void;
}

export interface PassReport {
  /** Replies that were closed in this pass, with all their parts at the channel. */
  readonly acked: number;
  /** Replies that the owner has given up. */
  readonly dropped: number;
  /** Parts sent in this pass. */
  readonly sent: number;
  /** Questions that were written for the owner in this pass. */
  readonly asked: number;
  /** Replies that are not at the channel yet. */
  readonly waiting: number;
  /** Why the pass ended before its last row: the channel gives no answer, or another program works for this channel. */
  readonly stopped: "channel_down" | "lease_lost" | null;
}

type PartState = "delivered" | "wait";

class Stopped extends Error {
  readonly why: "channel_down" | "lease_lost";
  constructor(why: "channel_down" | "lease_lost") {
    super(why);
    this.why = why;
  }
}

export class OutboxWorker {
  readonly #options: WorkerOptions;
  readonly #attempts: Attempts;
  /** When this program first met an attempt of which nobody knows the end. The clock of the day can jump, so it is not used. */
  readonly #metAt = new Map<string, number>();
  #counts = { acked: 0, dropped: 0, sent: 0, asked: 0, waiting: 0 };
  #turn = 0;
  /** The first mistake of the channel in this pass. The other chats go on, and then it is told. */
  #trouble: unknown;
  #answers: GivenAnswer[] = [];
  #questions: OpenQuestion[] = [];

  constructor(options: WorkerOptions) {
    this.#options = options;
    this.#attempts = new Attempts(options.kernel, options.channel, options.clock);
  }

  /** Runs passes until one of them closes nothing or has to stop. What still waits is for a later run. */
  async drain(): Promise<PassReport> {
    const total = { acked: 0, dropped: 0, sent: 0, asked: 0 };
    for (;;) {
      const pass = await this.pass();
      total.acked += pass.acked;
      total.dropped += pass.dropped;
      total.sent += pass.sent;
      total.asked += pass.asked;
      const hasMore = pass.waiting > 0 && pass.acked + pass.dropped > 0;
      if (pass.stopped !== null || !hasMore)
        return { ...total, waiting: pass.waiting, stopped: pass.stopped };
    }
  }

  /** One pass over the waiting replies of this channel, oldest first. */
  async pass(): Promise<PassReport> {
    const { kernel, channel, lease } = this.#options;
    this.#counts = { acked: 0, dropped: 0, sent: 0, asked: 0, waiting: 0 };
    const turn = await lease.take();
    if (turn === null) return { ...this.#counts, stopped: "lease_lost" };
    this.#turn = turn;
    this.#trouble = undefined;
    const rows = await waitingRows(kernel, targetOf(channel));
    await this.#attempts.read(new Set(rows.map((row) => row.idempotency_key)));
    this.#answers = await givenAnswers(kernel, channel, this.#options.clock);
    this.#questions = (await openQuestions(kernel, this.#options.clock)).filter(
      (one) => one.channel === channel,
    );
    // A chat with an unsure reply waits: nothing after it in that chat may go out first.
    const stuck = new Set<string>();
    let done = 0;
    try {
      for (const row of rows) {
        if (await this.#reply(row, stuck)) done += 1;
      }
      await this.#tidy(rows);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      return { ...this.#counts, waiting: rows.length - done, stopped: error.why };
    }
    if (this.#trouble !== undefined) throw this.#trouble;
    return { ...this.#counts, waiting: rows.length - done, stopped: null };
  }

  /** True when the reply is done with. */
  async #reply(row: Row, stuck: Set<string>): Promise<boolean> {
    const reply = this.#own(row);
    if (reply === undefined) return this.#unreadable(row);
    if (this.#answer(row.idempotency_key, "drop") !== undefined) {
      await this.#finish(row);
      this.#counts.dropped += 1;
      return true;
    }
    if (stuck.has(reply.chat_id)) return false;
    this.#at("gateway.send.before-lookup");
    for (let index = 0; index < reply.parts.length; index += 1) {
      const state = await this.#part(reply, index).catch((error: unknown) => {
        if (error instanceof Stopped || error instanceof KernelError) throw error;
        this.#trouble ??= error;
        return "wait" as const;
      });
      if (state === "delivered") continue;
      stuck.add(reply.chat_id);
      return false;
    }
    this.#at("gateway.send.before-ack");
    await this.#finish(row);
    this.#counts.acked += 1;
    return true;
  }

  /** A row counts as a reply only when `enqueueReply` can have written it: with the own marker, under its own key, for this channel. */
  #own(row: Row): OutboundMessage | undefined {
    try {
      const reply = parseOutbound(row.payload);
      const isOwn = row.idempotency_key.startsWith("hx-");
      const fits = reply.idempotency_key === row.idempotency_key;
      return isOwn && fits && reply.channel === this.#options.channel ? reply : undefined;
    } catch (error) {
      // intentionally ignored: the owner is asked about a row that is no reply, and hears that it cannot be read.
      if (error instanceof GatewayError) return undefined;
      throw error;
    }
  }

  async #unreadable(row: Row): Promise<boolean> {
    if (this.#answer(row.idempotency_key, "drop") !== undefined) {
      await this.#finish(row);
      this.#counts.dropped += 1;
      return true;
    }
    await this.#ask("malformed", { key: row.idempotency_key, chat_id: "" }, 0, 0, "");
    return false;
  }

  async #part(reply: OutboundMessage, index: number): Promise<PartState> {
    const { transport, clock } = this.#options;
    const key = reply.idempotency_key;
    let known = this.#attempts.of(key, index);
    if (known.step === "delivered") return "delivered";
    if (known.step === "begun" || known.step === "refused") {
      const answer = this.#answers.find(
        (one) => one.reply_key === key && one.index === index && one.attempt === known.attempt,
      );
      if (answer?.answer === "arrived") {
        await this.#attempts.write(key, index, known.attempt, "delivered");
        return "delivered";
      }
      if (answer?.answer === "again") {
        await this.#attempts.write(key, index, known.attempt, "again");
        known = { attempt: known.attempt, step: "again" };
      }
    }
    const state = await transport
      .lookup(partKey(this.#messageFor(reply, index, known.attempt), index))
      .catch((error: unknown) => {
        if (error instanceof GatewayError && error.code === "ERR_CHANNEL_DOWN")
          throw new Stopped("channel_down");
        throw error;
      });
    if (state === "present") {
      await this.#attempts.write(key, index, known.attempt, "delivered");
      return "delivered";
    }
    const about = { key, chat_id: reply.chat_id };
    const text = reply.parts[index] ?? "";
    if (known.step === "refused") {
      await this.#ask("refused", about, index, known.attempt, text);
      return "wait";
    }
    if (known.step === "begun") {
      if (state === "unknown") {
        await this.#ask("unsure_delivery", about, index, known.attempt, text);
        return "wait";
      }
      // It may still be on its way: a message can turn up after the channel has said that it is not there.
      const met = `${key} ${index} ${known.attempt}`;
      const since = this.#metAt.get(met) ?? clock.monotonicMs();
      this.#metAt.set(met, since);
      if (clock.monotonicMs() - since < transport.traits.settle_ms) return "wait";
      await this.#attempts.write(key, index, known.attempt, "gone");
      this.#metAt.delete(met);
    }
    // A part that never went out, or of which all attempts are known to be gone, cannot be there: whether the channel can tell or not.
    return this.#send(reply, index, known.attempt + 1);
  }

  /**
   * The message as the channel is asked for one attempt. A retry keeps the ID of the reply, so that a late copy of an earlier attempt is
   * refused. Only after the owner has said `again` does an attempt get an ID of its own.
   */
  #messageFor(reply: OutboundMessage, index: number, attempt: number): OutboundMessage {
    if (!this.#attempts.againBefore(reply.idempotency_key, index, attempt)) return reply;
    return { ...reply, idempotency_key: `${reply.idempotency_key}-a${attempt}` };
  }

  async #send(reply: OutboundMessage, index: number, attempt: number): Promise<PartState> {
    const { lease, transport, clock } = this.#options;
    const key = reply.idempotency_key;
    if (!(await lease.holds(this.#turn))) throw new Stopped("lease_lost");
    // Whoever writes this row first sends. Another program that got here at the same moment does not.
    if (!(await this.#attempts.write(key, index, attempt, "begun")))
      throw new Stopped("lease_lost");
    this.#at("gateway.send.before-send");
    const result = await transport.send(this.#messageFor(reply, index, attempt), index);
    this.#at("gateway.send.after-send");
    if (result === "delivered") {
      this.#counts.sent += 1;
      await this.#attempts.write(key, index, attempt, "delivered");
      return "delivered";
    }
    if (result === "refused") {
      await this.#attempts.write(key, index, attempt, "refused");
      const about = { key, chat_id: reply.chat_id };
      await this.#ask("refused", about, index, attempt, reply.parts[index] ?? "");
      return "wait";
    }
    // Nobody knows. The next pass asks the channel first.
    this.#metAt.set(`${key} ${index} ${attempt}`, clock.monotonicMs());
    return "wait";
  }

  #answer(replyKey: string, answer: GivenAnswer["answer"]): GivenAnswer | undefined {
    return this.#answers.find((one) => one.reply_key === replyKey && one.answer === answer);
  }

  async #ask(
    reason: QuestionReason,
    reply: { readonly key: string; readonly chat_id: string },
    index: number,
    attempt: number,
    text: string,
  ): Promise<void> {
    const { kernel, channel, clock } = this.#options;
    const about = { reason, channel, chat_id: reply.chat_id, reply_key: reply.key, index, attempt };
    if (await askOwner(kernel, about, text, clock)) this.#counts.asked += 1;
  }

  /** The reply first: what is left behind after a kill here belongs to no waiting reply and goes in the next pass. */
  async #finish(row: Row): Promise<void> {
    await closeRow(this.#options.kernel, row.outbox_id);
    this.#at("gateway.send.after-ack");
    await this.#attempts.forget(row.idempotency_key);
    for (const met of this.#metAt.keys())
      if (met.startsWith(`${row.idempotency_key} `)) this.#metAt.delete(met);
  }

  /** Closes the questions and answers whose reply is done, and the answers that were acted on. */
  async #tidy(rows: readonly Row[]): Promise<void> {
    const { kernel, channel } = this.#options;
    const waiting = new Set(rows.map((row) => row.idempotency_key));
    const still = new Set(
      (await waitingRows(kernel, targetOf(channel))).map((row) => row.idempotency_key),
    );
    const isOpen = (about: { reply_key: string; index: number; attempt: number }): boolean => {
      if (!still.has(about.reply_key)) return false;
      if (!waiting.has(about.reply_key)) return true;
      const known = this.#attempts.of(about.reply_key, about.index);
      return known.attempt === about.attempt && known.step !== "delivered";
    };
    for (const question of this.#questions)
      if (!isOpen(question)) await closeRow(kernel, question.outbox_id);
    for (const answer of this.#answers) {
      if (isOpen(answer)) continue;
      await closeRow(kernel, answer.question_id);
      await closeRow(kernel, answer.outbox_id);
    }
  }

  #at(point: string): void {
    this.#options.at?.(point);
  }
}
