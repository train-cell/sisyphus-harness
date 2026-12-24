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
  // stands in: the program and the folder of a run. The jobs here are messages, thus nobody may ask for them.
  worker: {
    start: () => {
      throw new Error("no run here");
    },
  },
  // stands in: git, which makes the folder of a run. For the same reason nobody may ask it.
  worktrees: {
    open: () => Promise.reject(new Error("no worktree here")),
    close: () => Promise.resolve(null),
    pathOf: (name) => name,
  },
  // stands in: a computer that is not busy. The one that runs the tests is.
  room: () => Promise.resolve([]),
  atOnce: 4,
  catchUp: 500,
  lookEveryMs: 5,
  onNotice: ({ kind }) => process.stdout.write(`${kind}\n`),
});
scheduler.start();
