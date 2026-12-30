/**
 * What the requests of a task were for (plan §15 "What each receipt shows"): useful work apart from planning, repeated context, retries,
 * checks and learning. Everything comes from the record of the runs: the events say which request it was and what the server reported for it,
 * and the spans say how long it took. What neither of them says is counted as not measured, and it is never a zero.
 */
import { ASIDE } from "../loop/aside.ts";
import type { SpanRow } from "./metrics.ts";

/** In the order in which a receipt shows them. Every request belongs to exactly one. */
export const DUTIES = ["work", "planning", "retries", "checks", "learning"] as const;
export type Duty = (typeof DUTIES)[number];

export interface SplitSpan extends SpanRow {
  readonly start_ns: number;
  readonly end_ns: number;
}

export interface SplitRun {
  /** What the whole run was for. A single request of it can still be a retry. */
  readonly duty: Duty;
  readonly events: readonly { readonly ts_utc: string; readonly payload: unknown }[];
  readonly spans: readonly SplitSpan[];
}

export interface Tokens {
  /** Read and written. Null: there were requests, and not one of them has a number. */
  readonly tokens: number | null;
  /** So many requests have no number, so `tokens` is the least that it can be. */
  readonly unmeasured: number;
}

export interface Share extends Tokens {
  readonly requests: number;
  /** The time that the models took. Null as soon as one request has no time. */
  readonly ms: number | null;
}

export interface Split {
  /** Without the context that a server says it has read again from its cache: that is `repeated`. */
  readonly shares: Readonly<Record<Duty, Share>>;
  /** `unmeasured`: requests whose server does not say it. Their repeated context is in the share of the request. */
  readonly repeated: Tokens;
  /** The checks that the harness ran itself. Null: the record does not say how long one took. */
  readonly commands: { readonly count: number; readonly ms: number | null };
  /** From the first request that got an answer to the first piece of that answer. Null: not measured. */
  readonly first_word_ms: number | null;
}

interface Usage {
  readonly input_uncached_tokens?: number | null;
  readonly input_cached_tokens?: number | null;
  readonly output_tokens?: number | null;
}

interface Payload {
  readonly phase?: unknown;
  readonly turn?: unknown;
  readonly refused?: unknown;
  readonly reason?: unknown;
  readonly use?: { readonly usage?: Usage; readonly tokens?: number };
}

type Open<T> = { -readonly [K in keyof T]: T[K] };

const numberOf = (value: unknown): number | null => (typeof value === "number" ? value : null);
const plus = (a: number | null | undefined, b: number | null | undefined): number | null =>
  typeof a === "number" && typeof b === "number" ? a + b : null;

/**
 * No model worked for it, and that is certain. A provider has turned the request away, or the program itself has said the last words of a run
 * that leads others. There is no span for either.
 */
const isIdle = ({ use }: Payload): boolean => use?.tokens === 0;
/** A request that the kernel has kept here, for example because it does not have the key, was none. */
const isRequest = (payload: Payload): boolean =>
  (payload.phase === ASIDE && !isIdle(payload)) ||
  (payload.phase === "retry" && payload.reason !== "provider_not_allowed") ||
  (payload.phase === "answer" && !isIdle(payload));

/** The runs of one task, the oldest first. */
export function splitOf(runs: readonly SplitRun[]): Split {
  const shares = Object.fromEntries(
    DUTIES.map((duty) => [duty, { requests: 0, tokens: 0, unmeasured: 0, ms: 0 }]),
  ) as Record<Duty, Open<Share>>;
  const repeated: Open<Tokens> = { tokens: 0, unmeasured: 0 };
  const commands: Open<Split["commands"]> = { count: 0, ms: 0 };
  let requests = 0;
  let first_word_ms: number | null = null;

  for (const { duty: whole, events, spans } of runs) {
    const spanOf = pairsOf(events, spans);
    let isAgain = false;
    let checkedAt: number | null = null;
    for (const event of events) {
      const payload = event.payload as Payload;
      const { phase, turn, refused, use } = payload;
      const at = Date.parse(event.ts_utc);
      if (phase === "repair") isAgain = true;
      if (phase === "verifying") checkedAt = at;
      if (phase === "check") {
        commands.count += 1;
        commands.ms = checkedAt === null ? null : plus(commands.ms, at - checkedAt);
        checkedAt = checkedAt === null ? null : at;
      }
      if (!isRequest(payload)) continue;

      requests += 1;
      const isWasted = phase === "retry" || refused !== undefined || (isAgain && whole === "work");
      const share = shares[isWasted && whole !== "learning" ? "retries" : whole];
      const isNoWork = isIdle(payload);
      const span = isNoWork ? undefined : spanOf(turn, phase === ASIDE);
      const { input_uncached_tokens: fresh, input_cached_tokens, output_tokens } = use?.usage ?? {};
      const cached = numberOf(input_cached_tokens);
      const read = plus(fresh, cached) ?? numberOf(span?.attributes.prompt_tokens);
      const all = plus(read, output_tokens);

      share.requests += 1;
      if (all === null) share.unmeasured += 1;
      else share.tokens = (share.tokens ?? 0) + all - (cached ?? 0);
      if (all === null || cached === null) repeated.unmeasured += 1;
      else repeated.tokens = (repeated.tokens ?? 0) + cached;
      if (!isNoWork)
        share.ms = span === undefined ? null : plus(share.ms, (span.end_ns - span.start_ns) / 1e6);
      if (phase !== ASIDE) first_word_ms ??= numberOf(span?.attributes.ttft_ms);
    }
  }

  for (const share of Object.values(shares))
    if (share.requests > 0 && share.unmeasured === share.requests) share.tokens = null;
  if (requests > 0 && repeated.unmeasured === requests) repeated.tokens = null;
  return { shares, repeated, commands, first_word_ms };
}

/**
 * The span of the next request of a turn, in the order in which they were sent. Both the events and the spans have one for each request that a
 * model may have worked on. When they have not the same number of them, because a worker was lost, nobody can say which belongs to which. A question
 * beside the conversation is asked before the first request of its turn, and its answer can come after all of them.
 */
function pairsOf(
  events: SplitRun["events"],
  spans: SplitRun["spans"],
): (turn: unknown, isAside: boolean) => SplitSpan | undefined {
  const sent = new Map<unknown, number>();
  const asides = new Set<unknown>();
  for (const { payload } of events) {
    const told = payload as Payload;
    if (!isRequest(told) || isIdle(told)) continue;
    sent.set(told.turn, (sent.get(told.turn) ?? 0) + 1);
    if (told.phase === ASIDE) asides.add(told.turn);
  }
  const kept = Map.groupBy(
    spans.filter(({ name }) => name === "harness.llm.call").sort((a, b) => a.start_ns - b.start_ns),
    ({ attributes }) => attributes.turn_index,
  );
  return (turn, isAside) => {
    const left = kept.get(turn);
    const count = sent.get(turn);
    if (left === undefined || count === undefined || left.length !== count) return undefined;
    sent.set(turn, count - 1);
    if (isAside) asides.delete(turn);
    return left.splice(asides.has(turn) ? 1 : 0, 1)[0];
  };
}
