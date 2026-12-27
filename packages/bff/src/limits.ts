/**
 * What one session may ask for (plan Appendix C "Limits"). A device gets less than the person at this computer: fewer requests a minute,
 * fewer streams and tickets for them at once, and a smaller body. A body that comes too slowly is cut off, and so is one that is too large. The numbers are
 * the only thing that differs between the two kinds of session.
 */
import { ApiError } from "./errors.ts";
import type { Session } from "./sessions.ts";

const MINUTE_MS = 60_000;

export const LIMITS = {
  local: { perMinute: 600, bodyBytes: 1 << 20, streams: 16, tickets: 16 },
  device: { perMinute: 120, bodyBytes: 64 << 10, streams: 4, tickets: 4 },
} as const;

/** A body must arrive in this long, or it is cut off. */
export const BODY_MS = 10_000;
/** The same for a row with a larger body of its own, over a slow wireless line. */
export const LARGE_BODY_MS = 30_000;

export class Limits {
  readonly #now: () => number;
  /** Keyed by the session itself, so what a session that has ended asked for goes with it. */
  readonly #asks = new WeakMap<Session, number[]>();

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Counts a request of the session. Too many in a minute is refused, and it may be asked again after a while. */
  ask(session: Session): void {
    const now = this.#now();
    const recent = (this.#asks.get(session) ?? []).filter((at) => now - at < MINUTE_MS);
    const most = kindOf(session).perMinute;
    if (recent.length >= most)
      throw new ApiError(
        429,
        "ERR_TOO_MANY",
        `this ${session.kind} asks too often. Wait a minute`,
        "safe",
      );
    recent.push(now);
    this.#asks.set(session, recent);
  }

  /** The most bytes of a body for this session. */
  bodyBytes(session: Session): number {
    return kindOf(session).bodyBytes;
  }

  /** The streams at once that this session may hold. */
  streams(session: Session): number {
    return kindOf(session).streams;
  }
}

const kindOf = (session: Session) => LIMITS[session.kind];
