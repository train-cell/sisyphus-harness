/**
 * Following a run in order (plan Appendix C, "No gap between catch-up and live display"). The engine does not know
 * where events come from: a source delivers the events after a sequence number. Today the source reads `run.events`
 * (poll). When the kernel sends `run.event` notifications, only the source changes. The engine drops repeats,
 * reconnects after a lost connection and goes on after the last sequence number, and raises a typed reset when a
 * sequence number is missing.
 */
import type { ContractTypes } from "../contracts.generated.ts";
import { KernelError } from "./errors.ts";

export type RunEvent = ContractTypes["RunEvent"];

export interface FollowOptions {
  readonly signal?: AbortSignal;
  /** How long a poll waits when no new event came. Default 250 ms. */
  readonly pollMs?: number;
  /** How many lost connections in a row are retried. Default 10. */
  readonly reconnectAttempts?: number;
}

/** Where the events come from. `next` returns the events after `afterSeq`, or an empty list when none came yet. */
export interface EventSource {
  next(afterSeq: number, signal: AbortSignal): Promise<readonly RunEvent[]>;
  /** Makes the source usable again after a lost connection. */
  reopen(signal: AbortSignal): Promise<void>;
}

/** The sequence jumped: an event that the follow needed is missing. Read the run again and follow from there. */
export class FollowResetError extends KernelError {
  constructor(runId: string, expectedSeq: number, receivedSeq: number) {
    super({
      code: "ERR_FOLLOW_RESET",
      message: `the events of ${runId} jump from ${expectedSeq - 1} to ${receivedSeq}; read the run again and follow from its last sequence number`,
      outcome: "answered",
      retry: "safe",
      details: { run_id: runId, expected_seq: expectedSeq, received_seq: receivedSeq },
    });
    this.name = "FollowResetError";
  }
}

/** Failures that a new connection can cure. A closed client, a protocol violation or a refusal is not one. */
const TRANSPORT = new Set([
  "ERR_CONNECTION_LOST",
  "ERR_KERNEL_NOT_RUNNING",
  "ERR_CONNECT",
  "ERR_DEADLINE",
]);

export async function* followEvents(
  source: EventSource,
  runId: string,
  fromSeq: number,
  options: FollowOptions = {},
): AsyncGenerator<RunEvent, void, undefined> {
  const signal = options.signal ?? new AbortController().signal;
  const limit = options.reconnectAttempts ?? 10;
  let last = fromSeq;
  let failures = 0;
  while (!signal.aborted) {
    let batch: readonly RunEvent[];
    try {
      batch = await source.next(last, signal);
      failures = 0;
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof KernelError) || !TRANSPORT.has(error.code) || failures >= limit)
        throw error;
      failures += 1;
      await pause(Math.min(1000, 20 * 2 ** failures), signal);
      await source.reopen(signal).catch((again: unknown) => {
        if (signal.aborted) return;
        if (!(again instanceof KernelError) || !TRANSPORT.has(again.code)) throw again;
      });
      continue;
    }
    for (const event of batch) {
      if (event.run_seq <= last) continue;
      if (event.run_seq !== last + 1) throw new FollowResetError(runId, last + 1, event.run_seq);
      last = event.run_seq;
      yield event;
      if (signal.aborted) return;
    }
  }
}

/** A source that reads `run.events`. It waits `pollMs` when nothing new came. */
export function pollSource(
  fetch: (afterSeq: number, signal: AbortSignal) => Promise<readonly RunEvent[]>,
  reopen: (signal: AbortSignal) => Promise<void>,
  pollMs: number,
): EventSource {
  return {
    async next(afterSeq, signal) {
      const events = await fetch(afterSeq, signal);
      if (events.length === 0) await pause(pollMs, signal);
      return events;
    },
    reopen,
  };
}

/** Waits `ms`, or less when the signal ends first. It never throws. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) {
      done();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      done();
    }, ms);
    const stop = (): void => {
      clearTimeout(timer);
      done();
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}
