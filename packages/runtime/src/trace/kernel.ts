/**
 * Writes the spans of one run through the kernel (plan §15). Spans go out in order, in the background, through a queue with
 * a fixed room. A span that has no room, that the kernel refuses or sheds, or that comes after the end of the trace, is
 * counted. The count stands in the last `harness.turn` as `lost_spans`, so the last turn is written at the end of the run.
 *
 * A hook, a count or the context can name a turn before its request goes out. When the run ends in between, that turn is written all
 * the same, with `asked_model` false, so that nothing in the trace hangs below a span that is not there.
 */
import type { MethodParams } from "@harness/protocol";
import { type Clock, systemClock } from "../clock.ts";
import { codeOf } from "../errors.ts";
import { childSpanId, toolSpanId, turnSpanId } from "./ids.ts";
import type { EndSpan, RunTrace, SpanAttributes, SpanName, SpanStatus } from "./trace.ts";

/** What `ledger.write_span` takes, with the attributes of this runtime. */
type NewSpan = Omit<MethodParams["ledger.write_span"], "attributes"> & {
  readonly attributes: SpanAttributes;
};

/** How many spans may wait for the kernel. More than this are counted as lost. */
export const DEFAULT_CAPACITY = 256;
/** How long the end of a run waits for the queue. The rest is counted as lost. */
export const DEFAULT_DRAIN_MS = 2_000;

export interface KernelTraceOptions {
  /** The system connection. Only `ledger.write_span` is called on it. */
  readonly client: { call(method: "ledger.write_span", params: NewSpan): Promise<string | null> };
  readonly runId: string;
  /** The lease epoch of the worker's grant. A worker that takes the run over has a higher one. */
  readonly epoch: number;
  readonly sessionId: string;
  /** When the run began in the record, in milliseconds since 1970. A worker that takes the run over uses the same one. */
  readonly startedMs: number;
  readonly clock?: Pick<Clock, "now">;
  readonly capacity?: number;
  readonly drainMs?: number;
  /** Words that every turn of the run carries, such as where the run comes from. Metrics, IDs and shares only. */
  readonly root?: SpanAttributes;
}

const NAME_OF_TURN: SpanName = "harness.turn";

export class KernelTrace implements RunTrace {
  readonly #client: KernelTraceOptions["client"];
  readonly #runId: string;
  readonly #epoch: number;
  readonly #sessionId: string;
  readonly #startedMs: number;
  readonly #clock: Pick<Clock, "now">;
  readonly #capacity: number;
  readonly #drainMs: number;
  readonly #root: SpanAttributes;
  readonly #queue: NewSpan[] = [];
  /** The last turn that ended. It waits here until the next turn ends or the trace ends, so that it can say how many spans were lost. */
  #held: NewSpan | null = null;
  #sender: Promise<void> | null = null;
  #lost = 0;
  /** How many spans of each kind this worker began in each turn, so that each one has its own ID. */
  readonly #begun = new Map<string, number>();
  /** The turns that this worker has begun, and the newest of them. */
  readonly #turns = new Set<number>();
  #now = 1;
  /** The turns that something hangs below and that have not begun, with the start of the first such thing. */
  readonly #expected = new Map<number, number>();
  #closed = false;
  /** The code of the last failure of a write, for a test or a person to read. */
  #lastError: string | null = null;

  constructor(options: KernelTraceOptions) {
    this.#client = options.client;
    this.#runId = options.runId;
    this.#epoch = options.epoch;
    this.#sessionId = options.sessionId;
    this.#startedMs = options.startedMs;
    this.#clock = options.clock ?? systemClock;
    this.#capacity = options.capacity ?? DEFAULT_CAPACITY;
    this.#drainMs = options.drainMs ?? DEFAULT_DRAIN_MS;
    this.#root = options.root ?? {};
  }

  /** The number of spans that were not stored, so far. */
  get lost(): number {
    return this.#lost;
  }

  /** The code of the last failure of a write, or null. */
  get lastError(): string | null {
    return this.#lastError;
  }

  /** The turn that runs now. Before the first request it is the first one. */
  get now(): number {
    return this.#now;
  }

  turn(turn: number, attributes: SpanAttributes, startedMs = this.#clock.now()): EndSpan {
    const id = turnSpanId(this.#runId, this.#epoch, turn);
    const first = Math.min(startedMs, this.#expected.get(turn) ?? startedMs);
    this.#turns.add(turn);
    this.#now = turn;
    this.#expected.delete(turn);
    const own = {
      session_id: this.#sessionId,
      turn_index: turn,
      ...this.#root,
      ...attributes,
    };
    return this.#begin(NAME_OF_TURN, turn, null, id, own, first);
  }

  call(turn: number, attributes: SpanAttributes, startedMs?: number): EndSpan {
    const id = this.#child(turn, "harness.llm.call");
    const parent = this.#below(turn, startedMs);
    return this.#begin("harness.llm.call", turn, parent, id, attributes, startedMs);
  }

  tool(turn: number, callId: string, attributes: SpanAttributes): EndSpan {
    const id = toolSpanId(this.#runId, this.#epoch, turn, callId);
    return this.#begin("harness.tool.exec", turn, this.#below(turn), id, attributes);
  }

  note(name: SpanName, turn: number, attributes: SpanAttributes): EndSpan {
    return this.#begin(name, turn, this.#below(turn), this.#child(turn, name), attributes);
  }

  parentOf(turn: number, callId: string | undefined, startedMs: number): string {
    if (callId !== undefined) return toolSpanId(this.#runId, this.#epoch, turn, callId);
    // A hook knows the turn that was. Before the first request of this worker that one is not of this worker, or there was none.
    return this.#below(this.#turns.has(turn) ? turn : turn + 1, startedMs);
  }

  async close(): Promise<void> {
    for (const [turn, startedMs] of [...this.#expected].sort(([a], [b]) => a - b))
      this.turn(turn, { asked_model: false }, startedMs)({}, "UNSET");
    // The end of the run waits only as long as the setting, so a kernel that does not answer cannot hold the run.
    const drained = await settles(this.#sender, this.#drainMs);
    this.#closed = true;
    if (!drained) {
      this.#lost += this.#queue.length;
      this.#queue.length = 0;
    }
    const last = this.#held;
    this.#held = null;
    if (last === null) return;
    const row = withLost(last, this.#lost);
    // Written here and not in the queue, so that the count is the last one. Whatever does not come in time is not stored.
    // A write that does not come back in time may still land, so it is not counted as lost.
    await settles(this.#write(row), this.#drainMs);
  }

  /** The ID of a turn, for a span below it. */
  #below(turn: number, startedMs = this.#clock.now()): string {
    if (!this.#turns.has(turn))
      this.#expected.set(turn, Math.min(startedMs, this.#expected.get(turn) ?? startedMs));
    return turnSpanId(this.#runId, this.#epoch, turn);
  }

  /** The next ID of a span of this kind in this turn. The count is per worker, and the epoch tells the workers apart. */
  #child(turn: number, kind: string): string {
    const key = `${turn} ${kind}`;
    const index = (this.#begun.get(key) ?? 0) + 1;
    this.#begun.set(key, index);
    return childSpanId(this.#runId, this.#epoch, turn, kind, index);
  }

  #begin(
    name: SpanName,
    turn: number,
    parent: string | null,
    id: string,
    attributes: SpanAttributes,
    startedMs?: number,
  ): EndSpan {
    const started = startedMs ?? this.#clock.now();
    let ended = false;
    return (given = {}, status: SpanStatus = "OK") => {
      if (ended) return;
      ended = true;
      const finished = this.#clock.now();
      const row: NewSpan = {
        span_id: id,
        trace_id: this.#runId,
        parent_span_id: parent,
        session_id: this.#sessionId,
        turn_index: turn,
        name,
        start_ns: this.#ns(started),
        end_ns: this.#ns(Math.max(started, finished)),
        status,
        // The lease of the worker is on every row, so a row says which worker wrote it.
        attributes: { lease_epoch: this.#epoch, turn_index: turn, ...attributes, ...given },
        events: [],
      };
      if (name === NAME_OF_TURN) this.#hold(row);
      else this.#enqueue(row);
    };
  }

  /** Nanoseconds from the start of the run in the record, never negative. */
  #ns(atMs: number): number {
    return Math.max(0, atMs - this.#startedMs) * 1_000_000;
  }

  /** A turn is written when the next one has ended, so that the count of lost spans is known as far as possible. */
  #hold(row: NewSpan): void {
    // A turn that ends after the end of the trace has no place to go.
    if (this.#closed) {
      this.#lost += 1;
      return;
    }
    if (this.#held !== null) this.#enqueue(withLost(this.#held, this.#lost));
    this.#held = row;
  }

  #enqueue(row: NewSpan): void {
    if (this.#closed || this.#queue.length >= this.#capacity) {
      this.#lost += 1;
      return;
    }
    this.#queue.push(row);
    if (this.#sender === null) this.#sender = this.#send();
  }

  /**
   * One write at a time, in the order of the queue. The sender leaves the moment the queue is empty, in the same step, so a
   * span that arrives meanwhile starts a new sender. Nothing that a write throws can reach the run.
   */
  async #send(): Promise<void> {
    for (;;) {
      const row = this.#queue.shift();
      if (row === undefined) {
        this.#sender = null;
        return;
      }
      await this.#write(row);
    }
  }

  /** One write, outside the queue. It never throws: a failure is counted. */
  async #write(row: NewSpan): Promise<void> {
    try {
      const stored = await this.#client.call("ledger.write_span", row);
      if (stored === null) this.#lost += 1;
    } catch (error) {
      this.#lost += 1;
      this.#lastError = codeOf(error);
    }
  }
}

/** The row with the count of lost spans, which the last turn carries. */
function withLost(row: NewSpan, lost: number): NewSpan {
  return { ...row, attributes: { ...row.attributes, lost_spans: lost } };
}

/** Whether `work` ends within `ms`. A slow kernel does not keep the caller longer than that. */
async function settles(work: Promise<void> | null, ms: number): Promise<boolean> {
  if (work === null) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}
