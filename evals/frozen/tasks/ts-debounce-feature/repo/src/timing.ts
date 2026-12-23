// Timing helpers for UI handlers.
export function throttle<T extends unknown[]>(fn: (...args: T) => void, ms: number): (...args: T) => void {
  let last = 0;
  return (...args: T) => {
    const now = Date.now();
    if (now - last >= ms) {
      last = now;
      fn(...args);
    }
  };
}
