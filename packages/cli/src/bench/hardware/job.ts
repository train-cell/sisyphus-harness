/**
 * The program that does the work of a measurement, in a process of its own: the command itself stays free and hears Ctrl-C at once.
 * It ends by itself after a few seconds and says its looks as one JSON list. Words: a kind of work, then its numbers.
 */
import { closeSync, fsyncSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const MILLION = 1_000_000;
const CHUNK = 5 * MILLION;
const PIECE = 4 * 1024 * 1024;
/** A compiler makes the loop fast after a while. What comes before that is not counted. */
const WARM_UP_MS = 100;

/** Simple steps with whole numbers, each one needing the last. The result is used, so nobody can leave the loop out. */
function steps(count: number, from: number): number {
  let value = from;
  for (let step = 0; step < count; step += 1)
    value = (Math.imul(value, 1_664_525) + 1_013_904_223) | 0;
  return value;
}

/** Million steps in a second, once for each round. */
function processor(ms: number, rounds: number): number[] {
  let value = 1;
  const speed = (window: number): number => {
    const began = performance.now();
    let done = 0;
    while (performance.now() - began < window) {
      value = steps(CHUNK, value);
      done += CHUNK;
    }
    return done / MILLION / ((performance.now() - began) / 1000);
  };
  speed(WARM_UP_MS);
  const looks = Array.from({ length: rounds }, () => speed(ms));
  if (value === 0.5) throw new Error("a whole number became a half");
  return looks;
}

/** All threads at the same time. The looks of one round are added up. */
async function processors(ms: number, rounds: number, threads: number): Promise<number[]> {
  const workers = Array.from({ length: threads }, () => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { ms, rounds } });
    const online = new Promise((done) => worker.once("online", done));
    const looks = new Promise<number[]>((done, fail) => {
      worker.once("message", done);
      worker.once("error", fail);
    });
    return { worker, online, looks };
  });
  await Promise.all(workers.map(({ online }) => online));
  for (const { worker } of workers) worker.postMessage("go");
  const all = await Promise.all(workers.map(({ looks }) => looks));
  return Array.from({ length: rounds }, (_, round) =>
    all.reduce((sum, looks) => sum + (looks[round] ?? 0), 0),
  );
}

/** Copies a large piece of memory, too large for any cache. Megabytes in a second. */
function memory(bytes: number, rounds: number): number[] {
  const from = Buffer.alloc(bytes, 7);
  const to = Buffer.alloc(bytes, 1);
  return Array.from({ length: rounds }, () => speedOf(bytes, () => void from.copy(to)));
}

/** Writes a file and waits until it is on the disk. Megabytes in a second. */
function write(file: string, bytes: number, rounds: number): number[] {
  // Bytes without a pattern, because some disks press the others together.
  const piece = Buffer.alloc(PIECE);
  let value = 1;
  for (let at = 0; at < PIECE; at += 4) {
    value = steps(1, value);
    piece.writeInt32LE(value, at);
  }
  return Array.from({ length: rounds }, () =>
    speedOf(bytes, () => {
      const open = openSync(file, "w", 0o600);
      for (let done = 0; done < bytes; done += PIECE) writeSync(open, piece);
      fsyncSync(open);
      closeSync(open);
    }),
  );
}

function speedOf(bytes: number, work: () => void): number {
  const began = performance.now();
  work();
  return bytes / MILLION / ((performance.now() - began) / 1000);
}

/** What a test or a build does: it calculates, fills memory, and writes and removes a file. */
function work(folder: string, count: number): void {
  const memory = Buffer.alloc(16 * 1024 * 1024, steps(count, process.pid) & 255);
  const file = join(folder, `work-${process.pid}`);
  writeFileSync(file, memory.subarray(0, 1024 * 1024), { mode: 0o600 });
  rmSync(file);
}

const [kind = "", ...words] = process.argv.slice(2);
const at = (index: number): number => Number(words[index]);
const say = (looks: readonly number[]) => process.stdout.write(JSON.stringify(looks));

if (!isMainThread) {
  const { ms, rounds } = workerData as { ms: number; rounds: number };
  parentPort?.once("message", () => parentPort?.postMessage(processor(ms, rounds)));
} else if (kind === "processor") say(processor(at(0), at(1)));
else if (kind === "processors") say(await processors(at(0), at(1), at(2)));
else if (kind === "memory") say(memory(at(0), at(1)));
else if (kind === "write") say(write(words[0] ?? "", at(1), at(2)));
else if (kind === "work") work(words[0] ?? "", at(1));
else throw new TypeError(`there is no work ${kind}`);
