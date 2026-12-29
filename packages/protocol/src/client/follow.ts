/**
 * Following a run in order (plan Appendix C, "No gap between catch-up and live display"). A follow opens its own
 * connection and calls `run.events` with `follow: true`. The answer is the catch-up; the kernel then sends each later
 * event as a `run.event` notification, a `run.reset` when the cursor has expired, and a `kernel.keepalive` every 30
 * seconds. For a run that has ended the kernel sends nothing more, no keep-alive either. So the engine ends after
 * the event that ends the run, after a reset whose snapshot has ended, and at once when nothing follows the cursor.
 * It drops repeats, raises a typed reset when a sequence number is missing, and reconnects after a lost connection:
 * no message for `keepAliveMs` counts as lost. It never reconnects after ERR_STALE_LEASE, which ends the follow with
 * that error.
 *
 * A reader that is too slow gets a reset too, though its events are still in the ledger. Whoever draws from the snapshot
 * says so with `onReset`. For everybody else the engine reads them there, so that nothing of a run is left out.
 */
import type { ContractTypes } from "../contracts.generated.ts";
import { KernelError } from "./errors.ts";

export type RunEvent = ContractTypes["RunEvent"];
export type Run = ContractTypes["Run"];

/**
 * The events after the last one the follow had are not delivered: the run as of `cursor` is `snapshot`, and the
 * follow goes on from `cursor`. Redraw from the snapshot.
 */
export interface RunReset {
  readonly run_id: string;
  readonly cursor: number;
  readonly snapshot: Run;
}

/** One message of a subscription: an event, a reset, a keep-alive, or that the run had ended at the cursor. */
export type LiveMessage =
  | { readonly kind: "event"; readonly event: RunEvent }
  | { readonly kind: "reset"; readonly reset: RunReset }
  | { readonly kind: "alive" }
  | { readonly kind: "ended" };

/** One connection's subscription. `next` waits for the next message; it throws when the connection is lost. */
export interface Subscription {
  next(signal: AbortSignal): Promise<LiveMessage>;
  /** The next events after a sequence number, from the ledger. Empty: it has none there. */
  read(afterSeq: number, signal: AbortSignal): Promise<readonly RunEvent[]>;
  close(): void;
}

/** Where the messages come from: a subscription that starts after a sequence number. */
export interface EventSource {
  subscribe(afterSeq: number, signal: AbortSignal): Promise<Subscription>;
}

export interface FollowOptions {
  readonly signal?: AbortSignal;
  /** How many lost connections in a row are retried. Default 10. */
  readonly reconnectAttempts?: number;
  /** A connection with no message for this long is lost. Default 90 seconds, the kernel sends one every 30. */
  readonly keepAliveMs?: number;
  /**
   * Called for each reset. The events between the last one the follow had and the reset are then not delivered. Without it they are read from
   * the ledger, and only events that are not there any more are left out.
   */
  readonly onReset?: (reset: RunReset) => void;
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

/** Event types that can end the stream of a run. */
export const TERMINAL_EVENTS: ReadonlySet<string> = new Set(["done", "error"]);

const ENDED_STATES: ReadonlySet<Run["state"]> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
] as const);

/** True for the event that ends its run: it names the terminal state. An `error` event without one reports a failure. */
function endsRun(event: RunEvent): boolean {
  return (
    TERMINAL_EVENTS.has(event.event_type) &&
    (event.payload as { readonly terminal_state?: unknown }).terminal_state !== undefined
  );
}

/** True when the run has ended and has no event after `seq`. */
export function endedAt(run: Run, seq: number): boolean {
  return ENDED_STATES.has(run.state) && run.last_seq <= seq;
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
    let subscription: Subscription | undefined;
    try {
      subscription = await source.subscribe(last, signal);
      for (;;) {
        const message = await subscription.next(signal);
        failures = 0;
        if (message.kind === "alive") continue;
        if (message.kind === "ended") return;
        if (message.kind === "reset") {
          const { cursor, snapshot } = message.reset;
          while (options.onReset === undefined && last < cursor) {
            const missed = await subscription.read(last, signal);
            if (missed[0]?.run_seq !== last + 1) break;
            for (const event of missed) {
              last = event.run_seq;
              yield event;
              if (endsRun(event)) return;
            }
          }
          last = Math.max(last, cursor);
          options.onReset?.(message.reset);
          if (endedAt(snapshot, last)) return;
          continue;
        }
        const event = message.event;
        if (event.run_seq <= last) continue;
        if (event.run_seq !== last + 1) throw new FollowResetError(runId, last + 1, event.run_seq);
        last = event.run_seq;
        yield event;
        if (endsRun(event)) return;
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof KernelError) || !TRANSPORT.has(error.code) || failures >= limit) {
        throw error;
      }
      failures += 1;
      await pause(Math.min(1000, 20 * 2 ** failures), signal);
    } finally {
      subscription?.close();
    }
  }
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
