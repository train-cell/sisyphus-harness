/**
 * A run from an event on, without a gap between what was and what is (plan Appendix C). The mark is the last event that is in the record.
 * First the live events after the mark begin to gather in a buffer. Then the record is read up to the mark, and then the buffer is given,
 * without what the reader has already. What cannot be given any more becomes a reset with the run as it stands.
 */
import { type FollowOptions, KernelError } from "@harness/protocol";
import { isLost, type KernelClient, read } from "../kernel.ts";
import type { KernelLine } from "../sessions.ts";
import type { ResetReason, Run, RunEvent, StreamMessage } from "../wire.ts";
import { type Held, type Limits, LiveBuffer } from "./buffer.ts";

/** Like the kernel does it for its own readers, and a limit for long events. */
const LIMITS: Limits = { events: 1_000, bytes: 8 << 20 };
const PAGE = 500;
/** So often in a row the kernel is looked for before the reader is told that it is not there. */
export const MOST_LOSSES = 10;
/** Without a new event in between, a second jump at the same place means that the record itself is broken. */
const MOST_JUMPS = 3;

export interface FollowRequest {
  readonly line: KernelLine;
  readonly runId: string;
  /** The last event that the reader has. */
  readonly after: number;
  readonly signal: AbortSignal;
  readonly limits?: Limits;
  readonly pauseMs?: (losses: number) => number;
}

export async function* follow(
  request: FollowRequest,
): AsyncGenerator<StreamMessage, void, undefined> {
  const { line, runId, signal, limits = LIMITS, pauseMs = pauseAfter } = request;
  let cursor = request.after;
  let losses = 0;
  let jumps = 0;
  while (!signal.aborted) {
    const own = new AbortController();
    const until = AbortSignal.any([signal, own.signal]);
    let client: KernelClient | null = null;
    try {
      client = await line.client();
      const run = await client.call("run.get", { run_id: runId });
      // A cursor from the future belongs to another run, or to a record that was brought back from a copy.
      if (cursor > run.last_seq) {
        yield resetTo(run, "expired");
        cursor = run.last_seq;
      }
      const mark = run.last_seq;
      const buffer = new LiveBuffer(limits);
      gather(client, runId, mark, until, buffer);
      while (cursor < mark && !signal.aborted) {
        const page = await client.call("run.events", {
          run_id: runId,
          after_seq: cursor,
          limit: PAGE,
        });
        if (page.reset !== undefined) {
          yield resetTo(page.reset.snapshot, "expired");
          cursor = page.reset.cursor;
        } else if (page.events.length === 0) throw jumped(runId, cursor);
        for (const event of page.events) {
          if (event.run_seq !== cursor + 1) throw jumped(runId, cursor);
          cursor = event.run_seq;
          jumps = 0;
          yield { type: "event", event };
        }
      }
      if (signal.aborted) return;
      losses = 0;
      yield { type: "live", cursor };
      for (;;) {
        const next = await buffer.take(signal);
        if (next === null) return;
        if (next.kind === "end") {
          yield { type: "ended", cursor };
          return;
        }
        if (next.kind === "overflow") {
          // The run and its last event are from one commit, so what the buffer has gathered since goes on right after it.
          const now = await client.call("run.get", { run_id: runId });
          if (now.last_seq > cursor) {
            cursor = now.last_seq;
            yield resetTo(now, "overflow");
          }
        } else if (next.kind === "reset") {
          if (next.cursor <= cursor) continue;
          cursor = next.cursor;
          yield resetTo(next.run, next.why);
        } else {
          const { event } = next;
          if (event.run_seq <= cursor) continue;
          if (event.run_seq !== cursor + 1) throw jumped(runId, cursor);
          cursor = event.run_seq;
          jumps = 0;
          yield { type: "event", event };
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isJump(error) && jumps < MOST_JUMPS) {
        // The record has what the live events left out, so it is read again from where the reader is.
        jumps += 1;
        continue;
      }
      if (!isGone(error) || losses >= MOST_LOSSES) throw error;
      if (losses === 0) yield { type: "lost" };
      losses += 1;
      if (client !== null) await line.drop(client);
      await pause(pauseMs(losses), signal);
    } finally {
      own.abort();
    }
  }
}

/** The last events up to this one, at most so many. What the record has not any more is left out. */
export async function eventsBefore(
  line: KernelLine,
  run_id: string,
  cursor: number,
  most: number,
): Promise<readonly RunEvent[]> {
  const found: RunEvent[] = [];
  for (let after_seq = Math.max(0, cursor - most); after_seq < cursor; ) {
    const limit = Math.min(PAGE, cursor - after_seq);
    const page = await read(line, (kernel) =>
      kernel.call("run.events", { run_id, after_seq, limit }),
    );
    const last = page.events.at(-1);
    if (page.reset !== undefined || last === undefined) break;
    found.push(...page.events);
    after_seq = last.run_seq;
  }
  return found;
}

/** Reads on without waiting for the reader, so that a slow one holds up nobody and fills nothing but this buffer. */
function gather(
  client: KernelClient,
  runId: string,
  mark: number,
  signal: AbortSignal,
  buffer: LiveBuffer,
): void {
  const options: FollowOptions = {
    signal,
    // A lost connection is mended out there, because it may take a new kernel.
    reconnectAttempts: 0,
    onReset: ({ cursor, snapshot }) =>
      buffer.put({ kind: "reset", why: "expired", cursor, run: snapshot }),
  };
  const readOn = async () => {
    for await (const event of client.follow(runId, mark, options)) buffer.put(heldOf(event));
    buffer.put({ kind: "end" });
  };
  readOn().catch((error: unknown) => buffer.fail(error));
}

const heldOf = (event: RunEvent): Held => ({
  kind: "event",
  event,
  bytes: Buffer.byteLength(JSON.stringify(event)),
});

const resetTo = (run: Run, why: ResetReason): StreamMessage => ({
  type: "reset",
  why,
  cursor: run.last_seq,
  run,
});

const JUMP = "ERR_FOLLOW_RESET";
const isJump = (error: unknown): boolean => error instanceof KernelError && error.code === JUMP;
const jumped = (runId: string, cursor: number) =>
  new KernelError({
    code: JUMP,
    message: `the events of ${runId} do not go on after ${cursor}`,
    outcome: "answered",
    retry: "safe",
  });

/** A kernel that stops in the middle of an answer lets the call run out of time. */
export const isGone = (error: unknown): boolean =>
  isLost(error) || (error instanceof KernelError && error.code === "ERR_DEADLINE");

export const pauseAfter = (losses: number): number => Math.min(2_000, 50 * 2 ** losses);

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}
