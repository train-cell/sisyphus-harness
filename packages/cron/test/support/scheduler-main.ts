/**
 * A scheduler as a program of its own, so that a test can kill it. Its clock is the text of a file. Every look at the clock follows
 * the one before at once.
 */
import { readFileSync } from "node:fs";
import { type Clock, SystemClock } from "../../src/clock.ts";
import { KernelLink } from "../../src/kernel.ts";
import { Scheduler } from "../../src/scheduler.ts";

const [home = "", clockFile = ""] = process.argv.slice(2);
const real = new SystemClock();
// stands in: the time of a day that a test chooses.
const clock: Clock = {
  now: () => new Date(readFileSync(clockFile, "utf8")),
  monotonicMs: () => real.monotonicMs(),
};
const link = KernelLink.at(home);
const scheduler = new Scheduler({
  call: link.call,
  clock,
  worker: { start: () => ({ done: Promise.resolve({ code: 0 }), stop: () => undefined }) },
  worktrees: {
    open: () => Promise.reject(new Error("no worktree here")),
    close: () => Promise.resolve(null),
    pathOf: (name) => name,
  },
  room: () => Promise.resolve([]),
  atOnce: 4,
  catchUp: 500,
  lookEveryMs: 5,
  onNotice: ({ kind }) => process.stdout.write(`${kind}\n`),
});
scheduler.start();
