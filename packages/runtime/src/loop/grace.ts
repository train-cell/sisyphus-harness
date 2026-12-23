/** Work of somebody else (a tool, a gate, a check) after the run was stopped: it gets a short time, then nobody waits. */
import type { Clock } from "../clock.ts";
import { RuntimeError } from "../errors.ts";

export interface Grace {
  readonly clock: Clock;
  readonly graceMs: number;
}

/** The result of the work. After `signal` it has `graceMs` to end; then this throws `ERR_NOT_STOPPED`. */
export async function withGrace<T>(
  work: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  { clock, graceMs }: Grace,
): Promise<T> {
  let stopTimer = () => {};
  let onAbort = () => {};
  const late = new Promise<never>((_, reject) => {
    onAbort = () => {
      stopTimer = clock.after(graceMs, () => {
        reject(new RuntimeError("ERR_NOT_STOPPED", "It did not stop in time after the run ended."));
      });
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work(signal), late]);
  } finally {
    stopTimer();
    signal.removeEventListener("abort", onAbort);
  }
}
