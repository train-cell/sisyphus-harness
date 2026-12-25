/**
 * Shows where the time of one turn goes: every call of the kernel and every program that is started, then the mean over the run.
 *
 *   node packages/cli/test/speed/show-turn.ts KERNEL
 */
import { ChildProcess } from "node:child_process";
import { KernelClient } from "@harness/protocol";
import { turns } from "./measure.ts";

interface Mark {
  readonly at: number;
  readonly what: string;
  readonly ms: number;
}

const marks: Mark[] = [];
const mark = (at: number, what: string) => marks.push({ at, what, ms: performance.now() - at });

const calls = KernelClient.prototype as unknown as {
  call(method: string, ...rest: unknown[]): Promise<unknown>;
};
const { call } = calls;
// watches: how long each call of the real kernel takes
calls.call = async function (method, ...rest) {
  const at = performance.now();
  try {
    return await call.call(this, method, ...rest);
  } finally {
    mark(at, method);
  }
};

const programs = ChildProcess.prototype as unknown as {
  spawn(this: ChildProcess, options: { readonly args?: readonly string[] }): unknown;
};
const { spawn } = programs;
// watches: how long each program that is started lives
programs.spawn = function (options) {
  const at = performance.now();
  const what = (options.args ?? []).map((word) => word.split("/").at(-1)).join(" ");
  this.once("exit", () => mark(at, `start ${what.slice(0, 80)}`));
  return spawn.call(this, options);
};

const [kernel] = process.argv.slice(2);
if (kernel === undefined) throw new Error("show-turn.ts KERNEL");
const requests: number[] = [];
await turns(kernel, undefined, requests);
const within = (from = 0, to = 0) =>
  marks.filter(({ at }) => at >= from && at < to).sort((a, b) => a.at - b.at);
const number = (value: number) => value.toFixed(1).padStart(7);

const [from = 0, to = 0] = requests.slice(30, 32);
console.log("  begin      ms");
for (const { at, ms, what } of within(from, to)) console.log(number(at - from), number(ms), what);
console.log(`the whole turn: ${(to - from).toFixed(1)} ms\n`);

const first = 5;
const last = requests.length - 1;
console.log("  times      ms   in a turn, on average");
const sums = Object.entries(
  Object.groupBy(within(requests[first], requests[last]), ({ what }) => what),
).map(([what, all = []]) => ({
  what,
  times: all.length,
  ms: all.reduce((sum, one) => sum + one.ms, 0),
}));
for (const { what, times, ms } of sums.sort((a, b) => b.ms - a.ms))
  console.log(number(times / (last - first)), number(ms / (last - first)), what);
