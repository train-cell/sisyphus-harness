/**
 * The attributes of the spans of a turn (plan §15). Metrics, IDs, digests and shares only: never a word of the person, an
 * argument, a path or an answer. A number that nobody measured is null, and never zero.
 */
import type { AttemptTiming } from "../loop/model-call.ts";
import type { Counts } from "../providers/usage.ts";
import type { SpanAttributes } from "./trace.ts";

/**
 * The words with which the two dialects say why an answer ended. What a provider writes there is its own text of any length, so
 * another word is `other` in the trace. The record of the attempt has it as it came.
 */
const FINISHES: ReadonlySet<string> = new Set([
  ...["stop", "length", "tool_calls", "function_call", "content_filter"],
  ...["end_turn", "max_tokens", "stop_sequence", "tool_use", "pause_turn", "refusal"],
  "model_context_window_exceeded",
  // The words of `/v1/responses`, which say how an answer ended (its streaming events, as the testkit replays them), and the ends that the harness writes itself when it stops a run.
  ...["completed", "incomplete", "failed", "max_output_tokens"],
  ...["max_messages", "steered", "reasoning_deadline_exceeded"],
]);

const GREEK = /\p{Script=Greek}/u;
const LATIN = /\p{Script=Latin}/u;

/** The shares of Greek and Latin letters of a text, as `el=0.62,la=0.38`. Null when the text has no such letter. */
export function languageMix(text: string): string | null {
  let greek = 0;
  let latin = 0;
  for (const letter of text) {
    if (GREEK.test(letter)) greek += 1;
    else if (LATIN.test(letter)) latin += 1;
  }
  const letters = greek + latin;
  if (letters === 0) return null;
  return `el=${(greek / letters).toFixed(2)},la=${(latin / letters).toFixed(2)}`;
}

export interface CallFacts {
  readonly providerId: string;
  readonly modelId: string;
  readonly timing: AttemptTiming | undefined;
  /** What the provider reported, or null when it reported nothing. */
  readonly counts: Counts | null;
  /** The finish reason as the adapter gives it. */
  readonly finish: string | null;
  /** The input tokens that the runtime predicted before the call, or null. */
  readonly predictedInput: number | null;
}

/**
 * The attributes of one attempt of a model request. `ttft_ms` runs from the start of the attempt to its first piece, and
 * `decode_tps` from the first piece to the last one. Both are null when the piece count does not give a measure.
 */
export function callAttributes(facts: CallFacts): SpanAttributes {
  const { timing, counts } = facts;
  const firstMs = timing?.firstMs ?? null;
  const lastMs = timing?.lastMs ?? null;
  const output = counts?.output ?? null;
  const ttft = firstMs === null || timing === undefined ? null : firstMs - timing.startedMs;
  const decodeMs = firstMs === null || lastMs === null ? 0 : lastMs - firstMs;
  const decodeTps =
    output === null || timing === undefined || timing.pieces < 2 || decodeMs <= 0
      ? null
      : output / (decodeMs / 1000);
  const inputTotal = counts?.inputTotal ?? null;
  const drift =
    facts.predictedInput === null || inputTotal === null || inputTotal === 0
      ? null
      : Math.round(((facts.predictedInput - inputTotal) / inputTotal) * 1000) / 10;
  return {
    provider_id: facts.providerId,
    model_id: facts.modelId,
    ttft_ms: ttft,
    decode_tps: decodeTps,
    prompt_tokens: inputTotal,
    cached_tokens: counts?.inputCached ?? null,
    completion_tokens: output,
    finish_reason: facts.finish === null || FINISHES.has(facts.finish) ? facts.finish : "other",
    drift_pct: drift,
  };
}
