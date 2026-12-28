/**
 * Why a provider read fewer tokens from its cache than for the request before (plan §7.3, §8.5). Only what the harness knows is said: the
 * parts that stood in front of each request, and what changed between two of them. A pause is a fact, and it is shown as one; it is never
 * named as the cause, because nobody here knows how long a provider keeps its cache.
 */
import { createHash } from "node:crypto";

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

const isFront = (value: unknown): value is Front => {
  if (typeof value !== "object" || value === null) return false;
  const front = value as Partial<Record<keyof Front, unknown>>;
  return (
    typeof front.model === "string" &&
    (front.effort === null || typeof front.effort === "string") &&
    typeof front.rules === "string" &&
    typeof front.tools === "string" &&
    Array.isArray(front.earlier) &&
    front.earlier.every((hash) => typeof hash === "string")
  );
};

/**
 * The answered requests of a run, in the order they were sent. The front and the time come from the request event before the answer;
 * an answer that used no tokens is no request, and a retry sends the request again, so the last one before the answer counts.
 */
export function askedOf(events: readonly RecordedEvent[]): Asked[] {
  const asked: Asked[] = [];
  let sent: { readonly front: Front | null; readonly at_ms: number } | null = null;
  for (const { ts_utc, payload } of events) {
    const status = payload as {
      readonly phase?: unknown;
      readonly turn?: unknown;
      readonly front?: unknown;
      readonly use?: {
        readonly tokens?: unknown;
        readonly usage?: { readonly input_cached_tokens?: unknown };
      };
    };
    if (status.phase === "request") {
      sent = { front: isFront(status.front) ? status.front : null, at_ms: Date.parse(ts_utc) };
    } else if (status.phase === "answer" && status.use?.tokens !== 0) {
      const cached = status.use?.usage?.input_cached_tokens;
      asked.push({
        turn: typeof status.turn === "number" ? status.turn : -1,
        cached: typeof cached === "number" ? cached : null,
        front: sent?.front ?? null,
        at_ms: sent?.at_ms ?? null,
      });
      sent = null;
    }
  }
  return asked;
}
