/** Work of somebody else (a tool, a gate, a check) after the run was stopped: it gets a short time, then nobody waits. */
import type { Clock } from "../clock.ts";
import { RuntimeError } from "../errors.ts";

export interface Grace {
  readonly clock: Clock;
  readonly graceMs: number;
}

/** The work goes on somewhere, and nobody waits for it any more. */
export const NOT_STOPPED = "ERR_NOT_STOPPED";

/** The result of the work. After `signal` it has `graceMs` to end; then this throws `ERR_NOT_STOPPED`. */
export async function withGrace<T>(
  work: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  { clock, graceMs }: Grace,
): Promise<T> {
  const late = Promise.withResolvers<never>();
  let stopTimer: (() => void) | undefined;
  const onAbort = () => {
    stopTimer = clock.after(graceMs, () => {
      const text = "It did not stop in time after the run ended.";
      late.reject(new RuntimeError(NOT_STOPPED, text));
    });
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([work(signal), late.promise]);
  } finally {
    stopTimer?.();
    signal.removeEventListener("abort", onAbort);
  }
}
