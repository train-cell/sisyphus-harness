/**
 * Why a provider read fewer tokens from its cache than for the request before (plan §7.3, §8.5). Only what the harness knows is said: the
 * parts that stood in front of each request, and what changed between two of them. A pause is a fact, and it is shown as one; it is never
 * named as the cause, because nobody here knows how long a provider keeps its cache.
 */
import { createHash } from "node:crypto";
import { THINKING_NOT_TAKEN, TOO_LARGE_REASON } from "../retry/policy.ts";

/** What stood in front of one request, as hashes: the same hash means the same bytes. */
export interface Front {
  readonly model: string;
  readonly effort: string | null;
  /** The instructions of the harness. */
  readonly rules: string;
  /** The tools that were offered. */
  readonly tools: string;
  /** One hash per message that was sent before this request, in order. */
  readonly earlier: readonly string[];
}

/**
 * A front as the record keeps it. A conversation grows with every request, so each one names only the messages that it has added behind the
 * `same` first ones of the request before it. The first request of a worker has them all, and `same` is 0.
 */
export interface FrontWritten extends Omit<Front, "earlier"> {
  readonly same: number;
  readonly added: readonly string[];
}

/** `before`: the messages of the request before this one, or none for the first one that a worker sends. */
export function frontWritten({ earlier, ...rest }: Front, before: readonly string[]): FrontWritten {
  const other = before.findIndex((hash, at) => hash !== earlier[at]);
  const same = other < 0 ? before.length : other;
  return { ...rest, same, added: earlier.slice(same) };
}

export interface Asked {
  readonly turn: number;
  /** Read from the cache. Null: the provider says nothing about its cache. */
  readonly cached: number | null;
  /** Null: the record does not say what stood in front of it. */
  readonly front: Front | null;
  /** When the request was sent, in milliseconds since the epoch. */
  readonly at_ms: number | null;
}

export type Cause =
  | { readonly kind: "model" }
  | { readonly kind: "effort" }
  | { readonly kind: "rules" }
  | { readonly kind: "tools" }
  /** The message with this number (from 1) was different from the one before. */
  | { readonly kind: "earlier"; readonly message: number }
  | { readonly kind: "shorter" };

export interface Miss {
  readonly turn: number;
  /** Tokens read from the cache less than for the request before. */
  readonly fewer: number;
  readonly causes: readonly Cause[];
  /** False when a part is not known, so the causes may be too few. */
  readonly complete: boolean;
  /** The time between the two requests: a fact, and never a cause. Null: a time is not known. */
  readonly paused_ms: number | null;
}

/** A hash of a value, short enough to keep for every request of a run. */
export function frontHash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value) ?? "")
    .digest("hex")
    .slice(0, 16);
}

/** Every request that read less from the cache than the one before it, with what changed in front of it. */
export function missesOf(asked: readonly Asked[]): Miss[] {
  const misses: Miss[] = [];
  for (let at = 1; at < asked.length; at += 1) {
    const before = asked[at - 1];
    const now = asked[at];
    if (before === undefined || now === undefined) continue;
    if (before.cached === null || now.cached === null) continue;
    const fewer = before.cached - now.cached;
    if (fewer <= 0) continue;
    const paused_ms = before.at_ms === null || now.at_ms === null ? null : now.at_ms - before.at_ms;
    const known = now.front !== null && before.front !== null;
    misses.push({
      turn: now.turn,
      fewer,
      causes: known ? causesOf(before.front as Front, now.front as Front) : [],
      complete: known,
      paused_ms,
    });
  }
  return misses;
}

function causesOf(before: Front, now: Front): Cause[] {
  const causes: Cause[] = [];
  if (before.model !== now.model) causes.push({ kind: "model" });
  if (before.effort !== now.effort) causes.push({ kind: "effort" });
  if (before.rules !== now.rules) causes.push({ kind: "rules" });
  if (before.tools !== now.tools) causes.push({ kind: "tools" });
  // A conversation that grows only appends: that is the normal case, and it is no cause.
  if (now.earlier.length < before.earlier.length) {
    causes.push({ kind: "shorter" });
  } else {
    const at = before.earlier.findIndex((hash, index) => hash !== now.earlier[index]);
    if (at >= 0) causes.push({ kind: "earlier", message: at + 1 });
  }
  return causes;
}

/** A record event as the run keeps it: when it was written, and what it says. */
export interface RecordedEvent {
  readonly ts_utc: string;
  readonly payload: unknown;
}

const areHashes = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((hash) => typeof hash === "string");

/** The whole front of a request, or null when the record does not tell all of it. `before`: the messages of the one before it. */
function frontIn(value: unknown, before: readonly string[] | null): Front | null {
  if (typeof value !== "object" || value === null) return null;
  const { model, effort, rules, tools, earlier, same, added } = value as Partial<
    Record<keyof Front | keyof FrontWritten, unknown>
  >;
  if (typeof model !== "string" || typeof rules !== "string" || typeof tools !== "string")
    return null;
  if (effort !== null && typeof effort !== "string") return null;
  const rest: Omit<Front, "earlier"> = { model, effort, rules, tools };
  // A record of an earlier day has all of them with every request.
  if (areHashes(earlier)) return { ...rest, earlier };
  if (!areHashes(added) || typeof same !== "number") return null;
  if (same === 0) return { ...rest, earlier: added };
  if (before === null || before.length < same) return null;
  return { ...rest, earlier: [...before.slice(0, same), ...added] };
}

/** These send the same turn again with other messages than the ones that the record names. */
const SENT_OTHERWISE: readonly unknown[] = [TOO_LARGE_REASON, THINKING_NOT_TAKEN];

/**
 * The answered requests of a run, in the order they were sent. The front and the time come from the request event before the answer;
 * an answer that used no tokens is no request, and a retry sends the request again, so the last one before the answer counts.
 */
export function askedOf(events: readonly RecordedEvent[]): Asked[] {
  const asked: Asked[] = [];
  let front: Front | null = null;
  /** When the request was sent that has no answer yet. */
  let at_ms: number | null = null;
  let messages: readonly string[] | null = null;
  for (const { ts_utc, payload } of events) {
    const status = payload as {
      readonly phase?: unknown;
      readonly turn?: unknown;
      readonly reason?: unknown;
      readonly front?: unknown;
      readonly use?: {
        readonly tokens?: unknown;
        readonly usage?: { readonly input_cached_tokens?: unknown };
      };
    };
    if (status.phase === "request") {
      front = frontIn(status.front, messages);
      messages = front?.earlier ?? null;
      at_ms = Date.parse(ts_utc);
    } else if (status.phase === "retry" && SENT_OTHERWISE.includes(status.reason)) {
      front = null;
    } else if (status.phase === "answer" && status.use?.tokens !== 0) {
      const cached = status.use?.usage?.input_cached_tokens;
      asked.push({
        turn: typeof status.turn === "number" ? status.turn : -1,
        cached: typeof cached === "number" ? cached : null,
        ...{ front, at_ms },
      });
      front = null;
      at_ms = null;
    }
  }
  return asked;
}
