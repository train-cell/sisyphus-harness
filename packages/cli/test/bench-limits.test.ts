/** From readings to limits (plan Appendix J1): a table of simulated computers. No clock, no file and no kernel. */
import { validate } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { type Heat, limitsOf, type Machine } from "../src/bench/hardware/limits.ts";
import { middle, nothing, readingOf } from "../src/bench/hardware/numbers.ts";

const GIB = 1024 ** 3;

function machine(cores: number, gib: number): Machine {
  return { os: "linux", os_version: "6.8.0", arch: "x64", cores, memory_bytes: gib * GIB };
}

interface Seen {
  readonly one?: number | null;
  readonly all?: number | null;
  readonly sandboxes?: number | null;
  readonly jobs?: number | null;
  /** Programs that ran or waited before, for each core. */
  readonly load?: number | null;
}

/** What a computer gave. A member that is left out or null could not be read. */
function seen(
  { one = null, all = null, sandboxes = null, jobs = null, load = null }: Seen,
  memory: number,
) {
  const speed = "million_steps_per_second";
  const read = (id: string, unit: "count" | typeof speed, value: number | null) =>
    value === null ? nothing(id, unit, "it did not start") : readingOf(id, unit, [value]);
  return [
    readingOf("memory_total", "bytes", [memory]),
    read("cpu_one_core", speed, one),
    read("cpu_all_cores", speed, all),
    read("sandboxes_at_once", "count", sandboxes),
    read("test_jobs_at_once", "count", jobs),
    read("load_before", "count", load),
  ].map(({ reading }) => reading);
}

const CALM: Heat = { before: "normal", after: "normal" };
const SILENT: Heat = { before: null, after: null };

function numbers(at: Machine, what: Seen, heat: Heat = CALM) {
  const { limits, reasons } = limitsOf(at, seen(what, at.memory_bytes), heat);
  const { runs, sandboxes, test_jobs, cron_jobs, local_model_bytes } = limits;
  const said = (name: string) => reasons.find(({ limit }) => limit === name)?.text ?? "";
  const model = local_model_bytes === null ? null : local_model_bytes / GIB;
  return { all: [runs, sandboxes, test_jobs, cron_jobs], model, said, reasons, limits };
}

describe("the limits of a computer", () => {
  it.each([
    [
      "8 GB and 2 cores",
      machine(2, 8),
      { one: 400, all: 780, sandboxes: 2, jobs: 2 },
      [2, 2, 1, 1],
      0,
    ],
    [
      "16 GB and 8 cores",
      machine(8, 16),
      { one: 1000, all: 7800, sandboxes: 8, jobs: 8 },
      [6, 6, 3, 3],
      0,
    ],
    [
      "128 GB and 18 cores",
      machine(18, 128),
      { one: 1400, all: 18_200, sandboxes: 12, jobs: 16 },
      [12, 12, 13, 6],
      64,
    ],
    [
      "many cores and little memory",
      machine(32, 8),
      { one: 1000, all: 30_000, sandboxes: 24, jobs: 24 },
      [2, 2, 1, 1],
      0,
    ],
    ["one core", machine(1, 4), { one: 300, all: 300, sandboxes: 1, jobs: 1 }, [1, 1, 1, 1], 0],
  ])("%s", (_name, at, what, expected, model) => {
    const got = numbers(at, what);
    expect(got.all).toEqual(expected);
    expect(got.model).toBe(model);
  });

  /** What one of each may need, as the reasons say it: half a GB for a run, 1 for its command, and 2 when that is a test. */
  it("everything at once and the model beside it fit in what is not kept for the person", () => {
    for (const cores of [2, 4, 8, 12, 18, 32])
      for (const gib of [8, 12, 16, 24, 32, 64, 128])
        for (const atOnce of [2, 6, 24, null]) {
          const what = { one: 1000, all: 1000 * cores, sandboxes: atOnce, jobs: atOnce };
          const { runs, sandboxes, test_jobs, local_model_bytes } = numbers(
            machine(cores, gib),
            what,
          ).limits;
          const others = Math.max(0, sandboxes - test_jobs);
          const needed = runs / 2 + others + test_jobs * 2 + (local_model_bytes ?? 0) / GIB;
          const kept = Math.max(Math.min(4, gib / 2), gib / 4);
          expect(needed + kept, `${cores} cores, ${gib} GB, ${atOnce}`).toBeLessThanOrEqual(gib);
        }
  });

  it("without any reading the numbers are careful, and each one says so", () => {
    const got = numbers(machine(18, 128), {});
    expect(got.all).toEqual([8, 8, 4, 4]);
    for (const name of ["sandboxes", "test_jobs"]) expect(got.said(name)).toContain("careful");
  });

  it("no reading of heat changes no number, and is said", () => {
    const what = { one: 1400, all: 18_200, sandboxes: 12, jobs: 16 };
    const [calm, silent] = [CALM, SILENT].map((heat) => numbers(machine(18, 128), what, heat));
    expect(silent?.all).toEqual(calm?.all);
    const about = silent?.reasons.filter(({ limit }) => limit === null);
    expect(about?.map(({ text }) => text).join()).toMatch(/heat/);
  });

  it("a computer that grew hot gets half, and the reason names it", () => {
    const what = { one: 1400, all: 18_200, sandboxes: 12, jobs: 16 };
    const got = numbers(machine(18, 128), what, { before: "normal", after: "warning" });
    expect(got.all).toEqual([6, 6, 7, 3]);
    expect(got.said("sandboxes")).toMatch(/hot/);
  });

  it.each([
    ["was hot before and stayed so", { before: "critical", after: "critical" }],
    ["cooled down meanwhile", { before: "warning", after: "normal" }],
  ] as const)("a computer that %s gets half too", (_name, heat) => {
    const what = { one: 1400, all: 18_200, sandboxes: 12, jobs: 16 };
    expect(numbers(machine(18, 128), what, heat).all).toEqual([6, 6, 7, 3]);
  });

  /** One alone is slow there too, so many at once do not look slower than they would on a computer that has nothing else to do. */
  it("measured while other programs kept the processor busy: no more than the careful numbers", () => {
    const what = { one: 1400, all: 18_200, sandboxes: 18, jobs: 18 };
    const at = machine(18, 128);
    expect(numbers(at, { ...what, load: 0.9 }).all).toEqual([13, 13, 13, 6]);
    const got = numbers(at, { ...what, load: 1 });
    expect(got.all).toEqual([8, 8, 4, 4]);
    for (const name of ["sandboxes", "test_jobs"])
      expect(got.said(name)).toMatch(/18 .*busy.*careful/);
    const few = numbers(at, { ...what, sandboxes: 3, jobs: 2, load: 4 });
    expect(few.all).toEqual([3, 3, 2, 1]);
  });

  describe("readings that contradict each other: the lower one counts, and the reason says so", () => {
    it("many commands at once, but the cores together do little more than one", () => {
      const got = numbers(machine(16, 64), { one: 1000, all: 3100, sandboxes: 16, jobs: 16 });
      expect(got.all.slice(1, 3)).toEqual([3, 3]);
      expect(got.said("sandboxes")).toMatch(/16 .*3\.1 times/);
    });

    it("all cores together slower than one alone", () => {
      const got = numbers(machine(8, 64), { one: 1000, all: 400, sandboxes: 8, jobs: 8 });
      expect(got.all).toEqual([1, 1, 1, 1]);
    });

    it("more at once than there are cores", () => {
      const got = numbers(machine(4, 64), { one: 1000, all: 9000, sandboxes: 24, jobs: 24 });
      expect(got.all.slice(1, 3)).toEqual([4, 3]);
    });

    it("few commands at once although the cores could do more", () => {
      const got = numbers(machine(16, 64), { one: 1000, all: 15_000, sandboxes: 2, jobs: 12 });
      expect(got.all).toEqual([2, 2, 12, 1]);
    });
  });

  it("each number names the reading behind it", () => {
    const from = (at: Machine, what: Seen) =>
      Object.fromEntries(
        numbers(at, what).reasons.map(({ limit, reading_id }) => [limit, reading_id]),
      );
    const all = { one: 1000, all: 15_800, sandboxes: 6, jobs: 9 };
    expect(from(machine(16, 128), all)).toEqual({
      runs: "sandboxes_at_once",
      sandboxes: "sandboxes_at_once",
      test_jobs: "test_jobs_at_once",
      cron_jobs: "sandboxes_at_once",
      local_model_bytes: "memory_total",
    });
    const memory = from(machine(16, 8), { ...all, sandboxes: 16, jobs: 16 });
    expect(new Set(Object.values(memory))).toEqual(new Set(["memory_total"]));
    // Nobody measured the cores: the system says how many there are.
    expect(from(machine(2, 64), { ...all, all: 2000 }).sandboxes).toBeNull();
  });

  it("every limit has exactly one reason with a plain sentence, whatever is missing", () => {
    const names = ["runs", "sandboxes", "test_jobs", "cron_jobs", "local_model_bytes"];
    for (const what of [
      {},
      { one: 5 },
      { all: 5 },
      { sandboxes: 3 },
      { jobs: 1, one: 0, all: 0 },
    ]) {
      const { reasons, limits } = numbers(machine(3, 6), what, SILENT);
      expect(reasons.flatMap(({ limit }) => limit ?? []).sort()).toEqual([...names].sort());
      for (const reason of reasons) {
        expect(validate("HardwareReason", reason)).toBeNull();
        expect(reason.text).toMatch(/^[A-Z0-9].*\.$/s);
      }
      expect(validate("HardwareLimits", limits)).toBeNull();
    }
  });
});

describe("a reading", () => {
  it("is the middle one of its looks, with the distance between the largest and the smallest", () => {
    const { reading } = readingOf("disk_write", "mb_per_second", [900, 1200, 1000.0004]);
    expect(reading).toEqual({
      reading_id: "disk_write",
      value: 1000,
      unit: "mb_per_second",
      spread: 300,
    });
    expect(middle([4, 1, 3, 2])).toBe(2.5);
  });

  it("of one look has no spread, and of none has no value but a reason", () => {
    expect(readingOf("battery_before", "percent", [80]).reading.spread).toBeNull();
    const { reading, why } = readingOf("disk_read", "mb_per_second", []);
    expect(reading).toMatchObject({ value: null, spread: null });
    expect(why).toMatch(/\.$/);
  });
});
