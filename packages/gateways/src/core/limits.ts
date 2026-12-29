/**
 * Replies per minute, per channel (plan H15 `max_replies_per_minute`). A loop of two bots gets no faster than this. The window counts on the
 * monotonic clock, so setting the wall clock back cannot give a channel more replies.
 */
import type { Clock } from "@harness/cron";
import { GatewayError } from "./errors.ts";

const WINDOW_MS = 60_000;

export class ReplyLimit {
  readonly #most: number;
  readonly #clock: Clock;
  readonly #sent = new Map<string, number[]>();

  constructor(perMinute: number, clock: Clock) {
    if (!Number.isInteger(perMinute) || perMinute < 1)
      throw new GatewayError("ERR_REPLY_LIMIT", "the limit is a whole number of replies, from 1");
    this.#most = perMinute;
    this.#clock = clock;
  }

  /** Takes one reply for the channel. False means that the message has to wait. */
  take(channel: string): boolean {
    return this.#takeBelow(channel, this.#most);
  }

  /** Takes one for a word that nobody has to have, and only while three quarters of the minute are free: an answer never waits for such a word. */
  takeSpare(channel: string): boolean {
    return this.#takeBelow(channel, this.#most / 4);
  }

  #takeBelow(channel: string, most: number): boolean {
    const now = this.#clock.monotonicMs();
    const recent = (this.#sent.get(channel) ?? []).filter((at) => now - at < WINDOW_MS);
    this.#sent.set(channel, recent);
    if (recent.length >= most) return false;
    recent.push(now);
    return true;
  }
}
