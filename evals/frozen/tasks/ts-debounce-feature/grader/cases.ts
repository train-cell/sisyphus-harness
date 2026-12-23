import { report } from "./case_report.ts";
import { debounce, throttle } from "./src/timing.ts";

// A clock that the grader owns. setTimeout, clearTimeout and Date.now read it, so the waits are
// exact and no real time passes.
const START = 100_000;
type Timer = { at: number; id: number; run: () => void };
let now = START;
let nextId = 1;
const timers = new Map<number, Timer>();

(globalThis as any).setTimeout = (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
  const id = nextId++;
  timers.set(id, { at: now + Number(ms), id, run: () => run(...args) });
  return id;
};
(globalThis as any).clearTimeout = (id: number) => {
  timers.delete(id);
};
(Date as any).now = () => now;

// Runs the timers that are due up to `ms` from now, in order, then stops the clock there.
function advance(ms: number): void {
  const end = now + ms;
  for (;;) {
    let next: Timer | undefined;
    for (const timer of timers.values()) {
      const earlier = next === undefined || timer.at < next.at || (timer.at === next.at && timer.id < next.id);
      if (timer.at <= end && earlier) next = timer;
    }
    if (next === undefined) break;
    timers.delete(next.id);
    now = next.at;
    next.run();
  }
  now = end;
}

// Makes the function under test, plays the steps, and returns each run as [time after start, arguments].
type Step = [string, ...unknown[]];
function trace(make: (fn: (...args: unknown[]) => void) => (...args: unknown[]) => void, steps: Step[]): unknown[] {
  timers.clear();
  now = START;
  const runs: unknown[] = [];
  const callable = make((...args: unknown[]) => {
    runs.push([now - START, args]);
  });
  for (const [kind, ...rest] of steps) {
    if (kind === "wait") advance(rest[0] as number);
    else callable(...rest);
  }
  timers.clear();
  return runs;
}

const debounced = (ms: number) => (fn: (...args: unknown[]) => void) => debounce(fn, ms);
const throttled = (ms: number) => (fn: (...args: unknown[]) => void) => throttle(fn, ms);

await report("one call, then 99 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "a"], ["wait", 99]]),
);
await report("one call, then 100 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "a"], ["wait", 100]]),
);
await report("one call, then 1000 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "a"], ["wait", 1000]]),
);
await report("one call, then 0 ms with a wait of 0 ms", () =>
  trace(debounced(0), [["call", "a"], ["wait", 0]]),
);
await report("one call with two arguments, then 100 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "x", 2], ["wait", 100]]),
);
await report("no call, then 1000 ms with a wait of 20 ms", () =>
  trace(debounced(20), [["wait", 1000]]),
);
await report("burst of three calls, 99 ms after the last one", () =>
  trace(debounced(100), [["call", "a"], ["wait", 50], ["call", "b"], ["wait", 40], ["call", "c"], ["wait", 99]]),
);
await report("burst of three calls, 100 ms after the last one", () =>
  trace(debounced(100), [["call", "a"], ["wait", 50], ["call", "b"], ["wait", 40], ["call", "c"], ["wait", 100]]),
);
await report("calls every 50 ms, then 100 ms of quiet", () =>
  trace(debounced(100), [
    ["call", 1], ["wait", 50], ["call", 2], ["wait", 50], ["call", 3], ["wait", 50],
    ["call", 4], ["wait", 50], ["call", 5], ["wait", 100],
  ]),
);
await report("calls 99 ms apart, then 100 ms of quiet", () =>
  trace(debounced(100), [
    ["call", 1], ["wait", 99], ["call", 2], ["wait", 99], ["call", 3], ["wait", 99],
    ["call", 4], ["wait", 100],
  ]),
);
await report("two single calls 200 ms apart", () =>
  trace(debounced(100), [["call", "a"], ["wait", 100], ["wait", 100], ["call", "b"], ["wait", 100]]),
);
await report("two debounced functions, the second called 10 ms after the first", () => {
  const first: unknown[] = [];
  const second: unknown[] = [];
  timers.clear();
  now = START;
  const one = debounce((n: unknown) => first.push([now - START, n]), 20);
  const two = debounce((n: unknown) => second.push([now - START, n]), 20);
  one(1);
  advance(10);
  two(2);
  advance(10);
  advance(10);
  timers.clear();
  return [first, second];
});
await report("throttle of 100 ms, calls at 0, 50, 100 and 150", () =>
  trace(throttled(100), [["call", 1], ["wait", 50], ["call", 2], ["wait", 50], ["call", 3], ["wait", 50], ["call", 4]]),
);
await report("throttle of 100 ms, calls at 0 and 99", () =>
  trace(throttled(100), [["call", 1], ["wait", 99], ["call", 2]]),
);
await report("throttle of 100 ms, calls at 0 and 100", () =>
  trace(throttled(100), [["call", 1], ["wait", 100], ["call", 2]]),
);
