/**
 * The port of the trace of one run (plan §15). The loop begins a span, and the span is ended by the function that the port
 * gives back. Nothing here waits for the store: a span is written in the background (see `kernel.ts`).
 */

/** The span names of the contract `SpanName`, with their prefix. */
export type SpanName =
  | "harness.turn"
  | "harness.hook.exec"
  | "harness.memory.retrieve"
  | "harness.tokenizer.count"
  | "harness.context.append"
  | "harness.llm.call"
  | "harness.tool.exec"
  | "harness.compaction";

export type SpanStatus = "OK" | "ERROR" | "UNSET";

/** Metrics, IDs, digests and sizes only. A number that nobody measured is null, never zero. */
export type SpanValue = string | number | boolean | null;
export type SpanAttributes = Readonly<Record<string, SpanValue>>;

/** Ends a span that has begun. A second call changes nothing. */
export type EndSpan = (attributes?: SpanAttributes, status?: SpanStatus) => void;

export interface RunTrace {
  /**
   * Begins the turn of one request. It has no parent. Its ID is `turnSpanId`. `startedMs` is when the turn began, which is before
   * its context is assembled; without it the turn begins now.
   */
  turn(turn: number, attributes: SpanAttributes, startedMs?: number): EndSpan;
  /**
   * Begins one attempt of a model request in a turn. `startedMs` is when the attempt really began, when the loop writes the span
   * only at its end; without it the span begins now.
   */
  call(turn: number, attributes: SpanAttributes, startedMs?: number): EndSpan;
  /** Begins a tool call in a turn. Its ID is `toolSpanId`, so a hook around it can name it. */
  tool(turn: number, callId: string, attributes: SpanAttributes): EndSpan;
  /** Begins any other span of the trace, under its turn. */
  note(name: SpanName, turn: number, attributes: SpanAttributes): EndSpan;
  /**
   * The span that something hangs below that another part writes itself, such as a hook: the call of its tool, or else its turn. What
   * runs before this worker has asked the model hangs below the turn that comes, which then begins with it.
   */
  parentOf(turn: number, callId: string | undefined, startedMs: number): string;
  /** Ends the trace. Waits for the queue for a short time only, then writes the last turn. */
  close(): Promise<void>;
}
