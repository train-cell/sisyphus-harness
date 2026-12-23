/** The end of a run, from wherever it comes. The first reason wins, and everything that waits hears of it at once. */
import type { ContractTypes } from "@harness/protocol";
import type { Interruption } from "../kernel/run-store.ts";

export type Stop =
  /** The run ends with this state. The reason is a state reason of the contract. */
  | {
      readonly kind: "end";
      readonly terminal: Exclude<ContractTypes["TerminalState"], "succeeded">;
      readonly reason: string;
    }
  /** Somebody else ended the run. Its receipt stands. */
  | { readonly kind: "ended" }
  /** The record cannot be written, or this worker no longer holds the run. Nothing more may happen. */
  | { readonly kind: "broken"; readonly error: unknown };

/** What a caller aborts its signal with, to say why. Any other reason is `user_cancelled`. */
export class Cancelled extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`cancelled: ${reason}`);
    this.name = "Cancelled";
    this.reason = reason;
  }
}

const REASON = /^[a-z][a-z0-9_]{0,63}$/;

export class RunControl {
  readonly #controller = new AbortController();
  readonly #release: (() => void)[] = [];
  #stop: Stop | null = null;

  /** Aborted as soon as the run is to end. */
  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  get stop(): Stop | null {
    return this.#stop;
  }

  end(terminal: Exclude<ContractTypes["TerminalState"], "succeeded">, reason: string): void {
    this.#set({ kind: "end", terminal, reason });
  }

  /** A failure of the record itself. It wins over every other reason, because no receipt can be written. */
  broken(error: unknown): void {
    if (this.#stop?.kind !== "broken") this.#stop = { kind: "broken", error };
    this.#controller.abort();
  }

  /** The caller's own signal: a cancel by the user. */
  listenToCaller(signal: AbortSignal | undefined): void {
    this.#listen(signal, (reason) => {
      const named = reason instanceof Cancelled && REASON.test(reason.reason);
      this.end("cancelled", named ? reason.reason : "user_cancelled");
    });
  }

  /** The record: the run was ended from outside, or was given to another worker. */
  listenToStore(signal: AbortSignal): void {
    this.#listen(signal, (reason) => {
      const why = reason as Interruption;
      if (why.kind === "ended") this.#set({ kind: "ended" });
      else this.broken(why.error);
    });
  }

  dispose(): void {
    for (const release of this.#release.splice(0)) release();
  }

  #listen(signal: AbortSignal | undefined, act: (reason: unknown) => void): void {
    if (signal === undefined) return;
    const heard = () => act(signal.reason);
    if (signal.aborted) {
      heard();
      return;
    }
    signal.addEventListener("abort", heard, { once: true });
    this.#release.push(() => signal.removeEventListener("abort", heard));
  }

  #set(stop: Stop): void {
    this.#stop ??= stop;
    this.#controller.abort();
  }
}
