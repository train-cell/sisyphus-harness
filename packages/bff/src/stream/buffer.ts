/**
 * Holds what happens now while a reader still reads what happened before (plan Appendix C "Replay Ring Buffer"). It has an end: when a
 * reader is too slow, everything held is dropped and the reader is told so once. Nothing is lost by that, because the record has it all.
 */
import type { ResetReason, Run, RunEvent } from "../wire.ts";

export type Held =
  | { readonly kind: "event"; readonly event: RunEvent; readonly bytes: number }
  | {
      readonly kind: "reset";
      readonly why: ResetReason;
      readonly cursor: number;
      readonly run: Run;
    }
  /** So many events were dropped that the reader has to begin at a snapshot. */
  | { readonly kind: "overflow" }
  | { readonly kind: "end" };

export interface Limits {
  readonly events: number;
  readonly bytes: number;
}

export class LiveBuffer {
  readonly #limits: Limits;
  #held: Held[] = [];
  #bytes = 0;
  #count = 0;
  #hasOverflowed = false;
  #failure: { readonly error: unknown } | null = null;
  #wake: () => void = () => undefined;

  constructor(limits: Limits) {
    this.#limits = limits;
  }

  put(item: Held): void {
    if (item.kind === "event") {
      this.#count += 1;
      this.#bytes += item.bytes;
      if (this.#count > this.#limits.events || this.#bytes > this.#limits.bytes) {
        this.#held = [];
        this.#count = 0;
        this.#bytes = 0;
        this.#hasOverflowed = true;
        this.#wake();
        return;
      }
    }
    this.#held.push(item);
    this.#wake();
  }

  /** The source has broken. What came before it is still given. */
  fail(error: unknown): void {
    this.#failure ??= { error };
    this.#wake();
  }

  /** The next one, in order. Null when the signal ended first. */
  async take(signal: AbortSignal): Promise<Held | null> {
    for (;;) {
      if (signal.aborted) return null;
      if (this.#hasOverflowed) {
        this.#hasOverflowed = false;
        return { kind: "overflow" };
      }
      const next = this.#held.shift();
      if (next !== undefined) {
        if (next.kind === "event") {
          this.#count -= 1;
          this.#bytes -= next.bytes;
        }
        return next;
      }
      if (this.#failure !== null) throw this.#failure.error;
      await this.#changed(signal);
    }
  }

  #changed(signal: AbortSignal): Promise<void> {
    return new Promise((done) => {
      const finish = () => {
        signal.removeEventListener("abort", finish);
        this.#wake = () => undefined;
        done();
      };
      this.#wake = finish;
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}
