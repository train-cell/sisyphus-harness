/** The parts of a measurement: the climb, the wait, and the private folder with its programs. */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { thisMachine } from "../src/bench/hardware/measure.ts";
import type { HardwareProfile } from "../src/bench/hardware/numbers.ts";
import { PrivateKernel } from "../src/bench/hardware/private-kernel.ts";
import { climb, levelsFor, SLOWER } from "../src/bench/hardware/ramp.ts";
import { waitForRoom } from "../src/bench/hardware/wait.ts";
import { profileText } from "../src/bench/hardware/words.ts";
import { Workshop } from "../src/bench/hardware/workshop.ts";
import { cells } from "../src/show/look.ts";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

const EXAMPLE = join(
  import.meta.dirname,
  "../../../schemas/examples/ability/good/profile-small-linux-greek.json",
);
const folders: string[] = [];
const open: Workshop[] = [];
afterEach(async () => {
  for (const workshop of open.splice(0)) await workshop.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function base(): string {
  const folder = mkdtempSync(join(tmpdir(), "b-"));
  folders.push(folder);
  return folder;
}

function workshopIn(folder: string): Workshop {
  const workshop = Workshop.open({ TMPDIR: folder });
  open.push(workshop);
  return workshop;
}

const never = new AbortController().signal;

describe("how many work at the same time", () => {
  /** Each one takes 100 ms while there is a core for it, and longer in proportion when there is none. */
  const machine = (cores: number) => async (atOnce: number) =>
    Array.from({ length: atOnce }, () => 100 * Math.max(1, atOnce / cores));
  const always = async () => true;

  it("ends where each one becomes slower", async () => {
    const levels = levelsFor(18);
    expect(levels).toEqual([1, 2, 3, 4, 6, 8, 12, 16, 18]);
    expect(await climb({ levels, run: machine(4), goesOn: always })).toBe(6);
    expect(await climb({ levels, run: machine(64), goesOn: always })).toBe(18);
    expect(await climb({ levels, run: machine(1), goesOn: always })).toBe(1);
    expect(SLOWER).toBeLessThan(2);
  });

  it("tries no more than there are cores, and never so many that the memory is gone", () => {
    expect(levelsFor(1)).toEqual([1]);
    expect(levelsFor(2)).toEqual([1, 2]);
    expect(Math.max(...levelsFor(128))).toBe(24);
  });

  it("one that hangs behind does not end the climb, and no time or no room does", async () => {
    const levels = levelsFor(8);
    const oneSlow = async (atOnce: number) => [
      ...Array.from({ length: atOnce }, () => 100),
      ...(atOnce > 2 ? [5000] : []),
    ];
    expect(await climb({ levels, run: oneSlow, goesOn: always })).toBe(8);
    expect(await climb({ levels, run: oneSlow, goesOn: async (level) => level <= 3 })).toBe(3);
  });
});

describe("the wait for room", () => {
  it("says for what, once for each change, and goes on when nothing is there any more", async () => {
    const answers = [["load"], ["load"], ["foreground", "memory"], []];
    const said: string[] = [];
    await waitForRoom({
      ask: async () => answers.shift() ?? [],
      say: (text) => said.push(text),
      signal: never,
      everyMs: 1,
    });
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/processor.*--now/s);
    expect(said[1]).toMatch(/your runs.*memory/s);
  });

  it("does not wait for what the measurement does itself", async () => {
    const ask = async () => ["load", "gpu", "heat"];
    const say = () => expect.unreachable("it waits for itself");
    await waitForRoom({ ask, say, signal: never, everyMs: 1, isOwnWork: true });
  });

  it("ends at once with Ctrl-C", async () => {
    const stop = new AbortController();
    const waits = waitForRoom({
      ask: async () => ["load"],
      say: () => stop.abort(),
      signal: stop.signal,
      everyMs: 60_000,
    });
    await expect(waits).rejects.toThrow(/abort/i);
  });
});

describe("the words for a person", () => {
  it.each([40, 80])("in %i columns a reading without a value has its whole reason", (width) => {
    const { value } = JSON.parse(readFileSync(EXAMPLE, "utf8")) as { value: HardwareProfile };
    const same = (text: string) => text;
    const paints = { strong: same, quiet: same, good: same, bad: same, warn: same, amber: same };
    const said = profileText(value, { width, ...paints });
    const why = value.reasons.find(({ reading_id: id }) => id === "disk_read")?.text;
    expect(said.replaceAll(/\s+/g, " ")).toContain(`Disk, read: ${why}`);
    for (const line of said.split("\n")) expect(cells(line)).toBeLessThanOrEqual(width);
  });
});

describe("the private folder", () => {
  it("is only for this user, and goes with every program in it", async () => {
    const place = base();
    const workshop = workshopIn(place);
    const [name = ""] = readdirSync(place);
    expect(name).toContain(String(process.pid));
    expect(execFileSync("ls", ["-ld", workshop.folder], { encoding: "utf8" })).toMatch(
      /^drwx------/,
    );
    const child = workshop.start("/bin/sleep", ["60"]);
    writeFileSync(join(workshop.folder, "αρχείο"), "1");
    await workshop.close();
    expect(child.signalCode).toBe("SIGKILL");
    expect(readdirSync(place)).toEqual([]);
  });

  it("a program ends with the signal, and one that fails says so", async () => {
    const workshop = workshopIn(base());
    const { ms, out } = await workshop.run("/bin/echo", ["καλημέρα"], never);
    expect(out).toBe("καλημέρα\n");
    expect(ms).toBeGreaterThan(0);
    await expect(workshop.run("/usr/bin/false", [], never)).rejects.toMatchObject({
      code: "ERR_BENCH_PROGRAM",
    });
    await expect(workshop.run("/not/there", [], never)).rejects.toMatchObject({ code: "ENOENT" });
    const stop = new AbortController();
    const long = workshop.run("/bin/sleep", ["60"], stop.signal);
    stop.abort();
    await expect(long).rejects.toThrow(/abort/i);
  });

  const folderOf = (place: string, pid: number) => {
    const folder = join(place, `hbench-${pid}-abc123`);
    mkdirSync(folder);
    writeFileSync(join(folder, "data"), "x");
    return folder;
  };

  it("what a killed measurement left is removed, and nothing of anybody else", async () => {
    const place = base();
    const gone = Number(execFileSync("/bin/sh", ["-c", "echo $$"], { encoding: "utf8" }));
    const left = folderOf(place, gone);
    const other = join(place, "somebody-else");
    mkdirSync(other);
    workshopIn(place);
    expect([left, other].map((folder) => existsSync(folder))).toEqual([false, true]);
  });

  it("does not open beside a measurement that works, and leaves its folder alone", async () => {
    const place = base();
    const used = folderOf(place, process.ppid);
    expect(() => workshopIn(place)).toThrow(/another measurement/);
    expect(readdirSync(place)).toEqual([`hbench-${process.ppid}-abc123`]);
    // Its number went to a program that began later. That one is no measurement, and nobody waits for it for ever.
    const longAgo = new Date("2026-01-01T00:00:00Z");
    utimesSync(used, longAgo, longAgo);
    workshopIn(place);
  });
});

it("a question to a model opens beside another one, and still removes what a killed one left", () => {
  const place = base();
  const [used, left] = [process.ppid, 999_999].map((pid) => join(place, `writer-${pid}-abc123`));
  for (const folder of [used, left]) mkdirSync(folder ?? "");
  const own = Workshop.open({ TMPDIR: place }, "writer");
  expect([used, left, own.folder].map((folder) => existsSync(folder ?? ""))).toEqual([
    ...[true, false, true],
  ]);
  return own.close();
});

/** Ctrl-C in a terminal goes to every program there, so the kernel of the measurement ends at the same moment. */
describe("the kernel of the measurement", () => {
  /** The program itself, and not the object: whoever asks it learns only from its answers that it is gone. */
  async function killKernelIn(folder: string): Promise<void> {
    const all = execFileSync("ps", ["-Axo", "pid=,command="], {
      encoding: "utf8",
      maxBuffer: ALL_PROCESSES,
    }).split("\n");
    const found = all.filter((line) => line.includes(`--app-home ${folder}/`));
    expect(found).toHaveLength(1);
    const pid = Number.parseInt(found[0] ?? "", 10);
    process.kill(pid, "SIGKILL");
    // On a busy computer it can still answer for a moment after the signal.
    while (isThere(pid)) await new Promise((done) => setTimeout(done, 1));
  }

  function isThere(pid: number): boolean {
    try {
      return process.kill(pid, 0);
    } catch {
      return false; // intentionally ignored: nobody has this number any more, which is the answer
    }
  }

  it.each([
    ["a commit", (kernel: PrivateKernel, stop: AbortSignal) => kernel.commit(stop)],
    ["a question for places", (kernel: PrivateKernel, stop: AbortSignal) => kernel.places(stop)],
    ["a command", (kernel: PrivateKernel, stop: AbortSignal) => kernel.command("nothing", 0, stop)],
  ])("%s does not wait for a kernel that is gone", async (_name, ask) => {
    const workshop = workshopIn(base());
    const stop = new AbortController();
    const { signal } = stop;
    const kernel = await PrivateKernel.start(workshop, kernelBinary(), thisMachine(), signal);
    await ask(kernel, signal);
    await killKernelIn(workshop.folder);
    const asked = ask(kernel, signal);
    const refused = expect(asked).rejects.toThrow();
    await new Promise((done) => setTimeout(done, 200));
    const began = performance.now();
    stop.abort();
    await refused;
    expect(performance.now() - began).toBeLessThan(500);
  });

  it("a start does not wait for a kernel that is gone", async () => {
    const workshop = workshopIn(base());
    const stop = new AbortController();
    const start = PrivateKernel.start(workshop, kernelBinary(), thisMachine(), stop.signal);
    const refused = expect(start).rejects.toThrow();
    while (!existsSync(join(workshop.folder, "h/run/kernel.sock")))
      await new Promise((done) => setTimeout(done, 1));
    await killKernelIn(workshop.folder);
    const began = performance.now();
    stop.abort();
    await refused;
    expect(performance.now() - began).toBeLessThan(500);
  });
});
