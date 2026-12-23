import { syncBuiltinESMExports } from "node:module";
import nodeTimers from "node:timers";
import { report } from "./case_report.ts";

// A clock that the grader owns, so the waits are exact and no real time passes. The usual ways to
// ask for the time and to wait read it: Date, performance.now, and the timers of Node with their
// methods, as globals and as imports. So it is set before the code under test is loaded.
const START = 100_000;
const realTurn = setImmediate;
const waiting = new Set<FalseTimer>();
const all: (FalseTimer | undefined)[] = [undefined];
let now = START;
let turns = 0;

class FalseTimer {
  at = 0;
  turn = 0;
  #isCleared = false;
  readonly #id = all.push(this) - 1;
  readonly #run: () => void;
  readonly #wait: number;
  readonly #repeats: boolean;

  constructor(run: () => void, ms: unknown, repeats: boolean) {
    this.#run = run;
    this.#wait = Number(ms) > 0 ? Number(ms) : 0;
    this.#repeats = repeats;
    this.refresh();
  }

  // As in Node: the wait begins again, also when the timer has already run, unless it was cleared.
  refresh(): this {
    if (!this.#isCleared) this.#start(this.#wait);
    return this;
  }

  #start(ms: number): void {
    this.at = now + ms;
    this.turn = ++turns;
    waiting.add(this);
  }

  fire(): void {
    waiting.delete(this);
    this.#run();
    if (this.#repeats && !this.#isCleared) this.#start(Math.max(this.#wait, 1));
  }

  close(): this {
    this.#isCleared = true;
    waiting.delete(this);
    return this;
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  [Symbol.toPrimitive](): number {
    return this.#id;
  }
}

type Run = (...args: unknown[]) => void;
const setFalse = (repeats: boolean) => (run: Run, ms?: unknown, ...args: unknown[]) =>
  new FalseTimer(() => run(...args), ms, repeats);
// Takes the timer or its number, and also nothing, as in Node.
const clearFalse = (timer?: unknown) => {
  all[Number(timer)]?.close();
};
const falseTimers = {
  setTimeout: setFalse(false),
  setInterval: setFalse(true),
  clearTimeout: clearFalse,
  clearInterval: clearFalse,
};
Object.assign(globalThis, falseTimers);
Object.assign(nodeTimers, falseTimers);
syncBuiltinESMExports();
performance.now = () => now;
Date.now = () => now;
globalThis.Date = new Proxy(Date, {
  construct: (RealDate, parts) => new RealDate(...((parts.length > 0 ? parts : [now]) as [number])),
});

const { debounce, throttle } = await import("./src/timing.ts");

// Runs the timers that are due up to `ms` from now, in order, then stops the clock there. After each
// one, the promises that waited for it go on.
async function advance(ms: number): Promise<void> {
  const end = now + ms;
  const next = () =>
    [...waiting].filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.turn - b.turn)[0];
  for (let timer = next(); timer !== undefined; timer = next()) {
    now = timer.at;
    timer.fire();
    await new Promise((resolve) => realTurn(resolve));
  }
  now = end;
}

// Makes the function under test, plays the steps, and returns each run as [time after start, arguments].
type Step = [string, ...unknown[]];
async function trace(make: (fn: Run) => Run, steps: Step[]): Promise<[number, unknown[]][]> {
  waiting.clear();
  now = START;
  const runs: [number, unknown[]][] = [];
  const callable = make((...args: unknown[]) => {
    runs.push([now - START, args]);
  });
  for (const [kind, ...rest] of steps) {
    if (kind === "wait") await advance(rest[0] as number);
    else callable(...rest);
  }
  waiting.clear();
  return runs;
}

// The steps need turns of the real loop, so they are played first, and then reported.
async function play(name: string, steps: () => Promise<unknown>): Promise<void> {
  const outcome = await steps().then(
    (value) => () => value,
    (error: unknown) => () => {
      throw error;
    },
  );
  await report(name, outcome);
}

const debounced = (ms: number) => (fn: Run) => debounce(fn, ms);
const throttled = (ms: number) => (fn: Run) => throttle(fn, ms);

await play("one call, then 99 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "a"], ["wait", 99]]),
);
await play("one call, then 100 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "a"], ["wait", 100]]),
);
await play("one call, then 1000 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "a"], ["wait", 1000]]),
);
// A real timer waits at least 1 ms, so the time of this run is left open.
await play("the arguments of one call, 1 ms after it, with a wait of 0 ms", async () =>
  (await trace(debounced(0), [["call", "a"], ["wait", 1]])).map(([, args]) => args),
);
await play("one call with two arguments, then 100 ms with a wait of 100 ms", () =>
  trace(debounced(100), [["call", "x", 2], ["wait", 100]]),
);
await play("no call, then 1000 ms with a wait of 20 ms", () =>
  trace(debounced(20), [["wait", 1000]]),
);
await play("burst of three calls, 99 ms after the last one", () =>
  trace(debounced(100), [["call", "a"], ["wait", 50], ["call", "b"], ["wait", 40], ["call", "c"], ["wait", 99]]),
);
await play("burst of three calls, 100 ms after the last one", () =>
  trace(debounced(100), [["call", "a"], ["wait", 50], ["call", "b"], ["wait", 40], ["call", "c"], ["wait", 100]]),
);
await play("calls every 50 ms, then 100 ms of quiet", () =>
  trace(debounced(100), [
    ["call", 1], ["wait", 50], ["call", 2], ["wait", 50], ["call", 3], ["wait", 50],
    ["call", 4], ["wait", 50], ["call", 5], ["wait", 100],
  ]),
);
await play("calls 99 ms apart, then 100 ms of quiet", () =>
  trace(debounced(100), [
    ["call", 1], ["wait", 99], ["call", 2], ["wait", 99], ["call", 3], ["wait", 99],
    ["call", 4], ["wait", 100],
  ]),
);
await play("two single calls 200 ms apart", () =>
  trace(debounced(100), [["call", "a"], ["wait", 100], ["wait", 100], ["call", "b"], ["wait", 100]]),
);
await play("two debounced functions, the second called 10 ms after the first", async () => {
  const first: unknown[] = [];
  const second: unknown[] = [];
  waiting.clear();
  now = START;
  const one = debounce((n: unknown) => first.push([now - START, n]), 20);
  const two = debounce((n: unknown) => second.push([now - START, n]), 20);
  one(1);
  await advance(10);
  two(2);
  await advance(10);
  await advance(10);
  waiting.clear();
  return [first, second];
});
await play("throttle of 100 ms, calls at 0, 50, 100 and 150", () =>
  trace(throttled(100), [["call", 1], ["wait", 50], ["call", 2], ["wait", 50], ["call", 3], ["wait", 50], ["call", 4]]),
);
await play("throttle of 100 ms, calls at 0 and 99", () =>
  trace(throttled(100), [["call", 1], ["wait", 99], ["call", 2]]),
);
await play("throttle of 100 ms, calls at 0 and 100", () =>
  trace(throttled(100), [["call", 1], ["wait", 100], ["call", 2]]),
);
