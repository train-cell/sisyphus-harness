/**
 * The measurement (plan Appendix J1): every part in its order, with an end for each part and one for all of them. A part that does not
 * work gives readings without a value and the reason, and the others go on.
 */
import { statfsSync } from "node:fs";
import { availableParallelism, release, totalmem } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { codeOf } from "../../cause.ts";
import { NotAvailable } from "../../errors.ts";
import type { Machine } from "./limits.ts";
import { type Look, nothing, readingOf, type Unit } from "./numbers.ts";
import { PrivateKernel } from "./private-kernel.ts";
import { climb, levelsFor } from "./ramp.ts";
import type { Workshop } from "./workshop.ts";

const MIB = 1024 ** 2;
const JOB = fileURLToPath(new URL("./job.ts", import.meta.url));
/** More threads than this say nothing new, and each of them takes memory. */
const MAX_THREADS = 64;
/** A disk that writes less than this gets the small file, or its part would take too long. */
const FAST_DISK = 500;
const LEAST_FREE = 2_000 * MIB;
/** Million steps of one test job when the speed of a core is not known, and its length in seconds when it is. */
const JOB_STEPS = 100;
const JOB_SECONDS = 0.2;

/** How long and how often. Tests take less. */
export interface Pace {
  /** Milliseconds of one look at the processor. */
  readonly window: number;
  /** Looks at the processor, the memory and the disk. */
  readonly rounds: number;
  /** Starts of a program, of a sandbox, and commits. */
  readonly starts: number;
  readonly climbs: number;
  /** After so many seconds what is left is not measured. */
  readonly seconds: number;
}

export const FULL: Pace = { window: 250, rounds: 5, starts: 15, climbs: 3, seconds: 50 };

export interface Around {
  readonly workshop: Workshop;
  readonly machine: Machine;
  /** Null when there is no kernel to start. */
  readonly binary: string | null;
  readonly pace: Pace;
  readonly signal: AbortSignal;
  readonly say: (text: string) => void;
  /** Waits between two parts while the person needs the computer. */
  readonly room: () => Promise<void>;
}

/** What a profile says about this computer. No serial number, no name of the computer and none of the person. */
export function thisMachine(): Machine {
  const os = { darwin: "macos", linux: "linux" }[process.platform as string];
  const arch = { arm64: "arm64", x64: "x64" }[process.arch as string];
  if ((os !== "macos" && os !== "linux") || (arch !== "arm64" && arch !== "x64"))
    throw new NotAvailable(`${process.platform} on ${process.arch} cannot be measured`);
  const cores = availableParallelism();
  return { os, os_version: release(), arch, cores, memory_bytes: totalmem() };
}

type Wanted = readonly (readonly [id: string, unit: Unit])[];

const KERNEL_LOOKS: Wanted = [
  ["sandbox_start", "milliseconds"],
  ["ledger_commit", "milliseconds"],
];
const SANDBOX_LOOK: Wanted = [["sandboxes_at_once", "count"]];

export async function measure(around: Around): Promise<Look[]> {
  const { workshop, machine, binary, pace, signal, say, room } = around;
  let deadline = performance.now() + pace.seconds * 1000;
  const looks: Look[] = [readingOf("memory_total", "bytes", [machine.memory_bytes])];

  /** One part. Its time ends after `seconds`, or earlier when the time of all parts does. */
  async function part(
    name: string,
    seconds: number,
    wanted: Wanted,
    work: (signal: AbortSignal, hasTime: () => boolean) => Promise<readonly Look[]>,
  ): Promise<void> {
    const waited = performance.now();
    await room();
    deadline += performance.now() - waited;
    const left = Math.min(deadline - performance.now(), seconds * 1000);
    const without = (why: string) =>
      looks.push(...wanted.map(([id, unit]) => nothing(id, unit, why)));
    if (left <= 0) {
      without("there was no time left for it");
      return;
    }
    say(`${name} …`);
    const end = AbortSignal.timeout(left);
    // Some time stays for the piece of work that has begun.
    const soon = performance.now() + left * 0.7;
    try {
      const both = AbortSignal.any([signal, end]);
      looks.push(...(await work(both, () => performance.now() < soon)));
    } catch (error) {
      signal.throwIfAborted();
      // The message of an error may have the name of a folder in it, and a folder may have the name of a person.
      without(end.aborted ? "it took too long" : `it did not work (${codeOf(error)})`);
    }
    signal.throwIfAborted();
  }

  const job = async (words: readonly (string | number)[], end: AbortSignal): Promise<number[]> => {
    const { out } = await workshop.run(process.execPath, [JOB, ...words.map(String)], end);
    return out === "" ? [] : (JSON.parse(out) as number[]);
  };
  const { window, rounds, starts, climbs } = pace;
  const speed = "million_steps_per_second";

  await part(
    "Processor",
    10,
    [
      ["cpu_one_core", speed],
      ["cpu_all_cores", speed],
    ],
    async (end) => {
      const threads = Math.min(machine.cores, MAX_THREADS);
      const one = await job(["processor", window, rounds], end);
      const all = await job(["processors", window, rounds, threads], end);
      return [readingOf("cpu_one_core", speed, one), readingOf("cpu_all_cores", speed, all)];
    },
  );

  await part("Memory", 5, [["memory_speed", "mb_per_second"]], async (end) => {
    const bytes = (machine.memory_bytes >= 8_000 * MIB ? 256 : 64) * MIB;
    return [readingOf("memory_speed", "mb_per_second", await job(["memory", bytes, rounds], end))];
  });

  const disk: Wanted = [
    ["disk_write", "mb_per_second"],
    ["disk_read", "mb_per_second"],
  ];
  await part("Disk", 12, disk, (end) => diskLooks(workshop, pace, job, end));

  await part("Start of a program", 4, [["process_start", "milliseconds"]], async (end) => {
    const times: number[] = [];
    for (let start = 0; start < starts; start += 1)
      times.push((await workshop.run("/usr/bin/true", [], end)).ms);
    return [readingOf("process_start", "milliseconds", times)];
  });

  const core = looks.find(({ reading }) => reading.reading_id === "cpu_one_core")?.reading.value;
  const steps = Math.round((core ? core * JOB_SECONDS : JOB_STEPS) * 1_000_000);
  await part(
    "Tests and builds at once",
    13,
    [["test_jobs_at_once", "count"]],
    async (end, hasTime) => {
      const run = async (atOnce: number) => {
        const words = [JOB, "work", workshop.folder, String(steps)];
        const all = Array.from({ length: atOnce }, () =>
          workshop.run(process.execPath, words, end),
        );
        return (await allOf(all)).map(({ ms }) => ms);
      };
      const goesOn = async () => hasTime();
      const levels = levelsFor(machine.cores);
      const best = await repeated(climbs, hasTime, () => climb({ levels, run, goesOn }));
      return [readingOf("test_jobs_at_once", "count", best)];
    },
  );

  if (binary === null) {
    for (const [id, unit] of [...KERNEL_LOOKS, ...SANDBOX_LOOK])
      looks.push(nothing(id, unit, "the kernel is not there"));
    return looks;
  }
  let kernel: PrivateKernel | null = null;
  try {
    await part("Start of a sandbox", 12, KERNEL_LOOKS, async (end) => {
      kernel = await PrivateKernel.start(workshop, binary, machine, end);
      const [sandbox, commit]: [number[], number[]] = [[], []];
      for (let start = 0; start < starts; start += 1) {
        sandbox.push(await kernel.command("nothing", 0, end));
        commit.push(await kernel.commit(end));
      }
      return [
        readingOf("sandbox_start", "milliseconds", sandbox),
        readingOf("ledger_commit", "milliseconds", commit),
      ];
    });
    await part("Sandboxes at once", 13, SANDBOX_LOOK, async (end, hasTime) => {
      const inside = kernel;
      if (inside === null) return SANDBOX_LOOK.map(([id, unit]) => nothing(id, unit, NO_KERNEL));
      let room: number | null = null;
      const run = (atOnce: number) =>
        allOf(Array.from({ length: atOnce }, (_, index) => inside.command("reading", index, end)));
      const goesOn = async (level: number) => {
        const places = await inside.places(end);
        if (places < level) room = places;
        return hasTime() && places >= level;
      };
      const levels = levelsFor(machine.cores);
      const best = await repeated(climbs, hasTime, () => climb({ levels, run, goesOn }));
      const look = readingOf("sandboxes_at_once", "count", best);
      const why = `The computer had room for no more than ${room} at once just then, so more was not tried.`;
      return [room === null ? look : { ...look, why }];
    });
  } finally {
    await (kernel as PrivateKernel | null)?.stop();
  }
  return looks;
}

const NO_KERNEL = "the kernel for the measurement did not start";

/** Several climbs, as many as there is time for, and at least one. */
async function repeated(
  times: number,
  hasTime: () => boolean,
  once: () => Promise<number>,
): Promise<number[]> {
  const found: number[] = [];
  do {
    try {
      found.push(await once());
    } catch (error) {
      // The time ended in the middle of a later climb. The first ones say enough.
      if (found.length === 0) throw error;
      break;
    }
  } while (found.length < times && hasTime());
  return found;
}

/** Waits for all of them, also when one fails, so that nothing works on behind the next part. */
async function allOf<T>(all: readonly Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(all);
  return Promise.all(all);
}

type Job = (words: readonly (string | number)[], end: AbortSignal) => Promise<number[]>;

async function diskLooks(
  workshop: Workshop,
  { rounds }: Pace,
  job: Job,
  end: AbortSignal,
): Promise<Look[]> {
  const { bavail, bsize } = statfsSync(workshop.folder);
  if (bavail * bsize < LEAST_FREE) {
    const why = "there is too little free space on the disk to try it";
    return [
      nothing("disk_write", "mb_per_second", why),
      nothing("disk_read", "mb_per_second", why),
    ];
  }
  const [first, second] = [join(workshop.folder, "disk-1"), join(workshop.folder, "disk-2")];
  const [small, large] = [64 * MIB, 256 * MIB];
  const [trial = 0] = await job(["write", first, small, 1], end);
  const bytes = trial < FAST_DISK ? small : large;
  const written = await job(["write", first, bytes, Math.min(rounds, 3)], end);
  const read: number[] = [];
  let why = "the system answers from its memory and not from the disk";
  try {
    // The system keeps in memory what a program has just written. `dd` can go around that, for the copy and for the reading.
    const dd = (...words: string[]) => workshop.run("/bin/dd", [...words, "bs=4194304"], end);
    await dd(`if=${first}`, `of=${second}`, "oflag=direct", "conv=notrunc,fsync");
    for (let round = 0; round < rounds; round += 1) {
      const { err, ms } = await dd(`if=${second}`, "of=/dev/null", "iflag=direct");
      read.push(bytes / 1_000_000 / (secondsOf(err) ?? ms / 1000));
    }
  } catch (error) {
    end.throwIfAborted();
    // Not every kind of disk can be read like that. What was read before the error does not count either.
    read.length = 0;
    why = `the disk cannot be read without the memory of the system (${codeOf(error)})`;
  }
  return [
    readingOf("disk_write", "mb_per_second", written),
    read.length === 0
      ? nothing("disk_read", "mb_per_second", why)
      : readingOf("disk_read", "mb_per_second", read),
  ];
}

/** The seconds that `dd` gives: "… in 0.03 secs" on macOS, "…, 0.03 s, …" on Linux. */
export function secondsOf(said: string): number | null {
  const found = / in ([\d.]+) secs|, ([\d.e-]+) s,/.exec(said);
  const seconds = Number(found?.[1] ?? found?.[2] ?? 0);
  return seconds > 0 ? seconds : null;
}
