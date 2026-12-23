/** Time as the runtime uses it. Tests inject their own, so that no test waits and none depends on a fast computer. */
export interface Clock {
  /** Milliseconds since 1970. */
  now(): number;
  /** Waits, or throws the reason of the signal as soon as it is aborted. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** Calls once after the time, unless the returned function was called before. */
  after(ms: number, action: () => void): () => void;
}

/** The longest wait that a timer of Node can hold. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export const systemClock: Clock = {
  now: () => Date.now(),
  async sleep(ms, signal) {
    const until = Date.now() + ms;
    for (;;) {
      signal.throwIfAborted();
      const left = until - Date.now();
      if (left <= 0) return;
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(
          () => {
            signal.removeEventListener("abort", stop);
            resolve();
          },
          Math.min(left, MAX_TIMER_MS),
        );
        signal.addEventListener("abort", stop, { once: true });
      });
    }
  },
  after(ms, action) {
    const until = Date.now() + ms;
    let timer: NodeJS.Timeout;
    const wait = () => {
      const left = until - Date.now();
      timer = setTimeout(
        left > MAX_TIMER_MS ? wait : action,
        Math.min(Math.max(left, 0), MAX_TIMER_MS),
      );
    };
    wait();
    return () => clearTimeout(timer);
  },
};
