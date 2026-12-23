/**
 * How long somebody waits for a hook. The runtime has the same two rules in `loop/grace.ts` and `loop/spend.ts` but does
 * not export them, so they stand here too; `test/time.test.ts` compares both, so that they cannot drift apart.
 */
import type { Clock, TaskContract } from "@harness/runtime";

/** The answer of `within` when the work did not end in time. It goes on somewhere, and nobody waits for it any more. */
export const LATE = Symbol("late");

/** The result of the work. After `signal` it has `patienceMs` to end; then the answer is `LATE`. */
export async function within<T>(
  work: Promise<T>,
  signal: AbortSignal,
  clock: Clock,
  patienceMs: number,
): Promise<T | typeof LATE> {
  const late = Promise.withResolvers<typeof LATE>();
  let stopTimer: (() => void) | null = null;
  const onAbort = () => {
    stopTimer = clock.after(patienceMs, () => late.resolve(LATE));
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([work, late.promise]);
  } finally {
    (stopTimer as (() => void) | null)?.();
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * When the runtime ends a run because its time is over: its own limit, counted from the submit, or so long before the
 * deadline that the receipt can still be written. `null` is a run without a limit.
 */
export function endOfRun(
  { caps, deadline_utc }: TaskContract,
  createdAt: string,
  graceMs: number,
): number | null {
  const limit = Date.parse(createdAt) + (caps.max_wall_ms ?? Number.POSITIVE_INFINITY);
  const deadline =
    deadline_utc === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(deadline_utc) - (2 * graceMs + 2_000);
  const end = Math.min(limit, deadline);
  return end === Number.POSITIVE_INFINITY ? null : end;
}
