/**
 * From readings to limits (plan Appendix J1). One pure function: the same readings give the same limits, and each limit says why.
 *
 * Every limit is the lowest of several bounds, so readings that contradict each other lead to the careful answer. The kernel does not
 * trust the result either: it caps each number by the cores and the memory that it sees itself, and lowers it while there is less room.
 */
import type { HardwareProfile, Reading } from "./numbers.ts";

export type Machine = HardwareProfile["machine"];
export type Limits = HardwareProfile["limits"];
export type Reason = HardwareProfile["reasons"][number];
export interface Heat {
  readonly before: HardwareProfile["heat_before"];
  readonly after: HardwareProfile["heat_after"];
}

const GIB = 1024 ** 3;
/** What the system and the other programs of the person keep: this much, or a quarter of the memory when that is more. */
const RESERVE = 4 * GIB;
/**
 * What one of each is planned with. A build or a large test takes far more than the small programs of the measurement. It is one of
 * the commands. All of them work at the same time, so they share the memory.
 */
const RUN = GIB / 2;
const SANDBOX = GIB;
const TEST_JOB = 2 * GIB;
/** One place: a run, its command, and half of what the command needs more when it is a test. So the tests find memory too. */
const PLACE = RUN + SANDBOX + (TEST_JOB - SANDBOX) / 2;
/** A model larger than this share of the memory leaves nothing for its context. */
const MODEL_SHARE = 2 / 3;
const MEMORY = "memory_total";
/** One program runs or waits for each core. The kernel lets no background work begin then, and calls it `load`. */
const BUSY = 1;

/** One bound with the sentence that explains it. */
interface Bound {
  readonly most: number;
  readonly from: string | null;
  readonly says: string;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));
const gigabytes = (bytes: number): string => `${Math.round(bytes / GIB)} GB`;

export function limitsOf(
  machine: Machine,
  readings: readonly Reading[],
  heat: Heat,
): { limits: Limits; reasons: Reason[] } {
  const { cores, memory_bytes: total } = machine;
  const value = (id: string) => readings.find(({ reading_id }) => reading_id === id)?.value ?? null;
  const spare = total - Math.max(Math.min(RESERVE, total / 2), total / 4);
  const isHot = [heat.before, heat.after].some(
    (level) => level === "warning" || level === "critical",
  );
  const isBusy = (value("load_before") ?? 0) >= BUSY;
  const [one, all] = [value("cpu_one_core"), value("cpu_all_cores")];
  const times = one === null || all === null || one <= 0 ? null : all / one;

  const forHarness = `${gigabytes(spare)} of ${gigabytes(total)} of memory are for the harness`;
  const coresFor = (atOnce: number | null): Bound[] =>
    times === null
      ? []
      : [
          {
            most: Math.round(times),
            from: "cpu_all_cores",
            says: `${atOnce === null ? "All" : `${atOnce} ran at once, but all`} cores together did only ${times.toFixed(1)} times the work of one.`,
          },
        ];
  const measured = (id: string, what: string, careful: number): Bound => {
    const atOnce = value(id);
    if (atOnce === null)
      return {
        most: careful,
        from: null,
        says: "It was not measured, so this is a careful number.",
      };
    const says = `${atOnce} ${what} ran at once before each became slower.`;
    // On a busy computer one alone is slow too, so many at once do not look slower.
    return isBusy && atOnce > careful
      ? {
          most: careful,
          from: "load_before",
          says: `${says} But other programs kept the processor busy, so this is a careful number.`,
        }
      : { most: atOnce, from: id, says };
  };

  const sandboxes = lowest(isHot, [
    measured("sandboxes_at_once", "commands in the sandbox", clamp(Math.floor(cores / 2), 2, 8)),
    { most: cores, from: null, says: `This computer has ${count(cores, "core")}.` },
    ...coresFor(value("sandboxes_at_once")),
    {
      most: Math.floor(spare / PLACE),
      from: MEMORY,
      says: `${forHarness}, and each command may need ${gigabytes(PLACE)} with its run and with room for tests.`,
    },
  ]);
  const places = sandboxes.most;
  const beside = spare - places * RUN;
  const testJobs = lowest(isHot, [
    measured("test_jobs_at_once", "heavy programs", clamp(Math.floor(cores / 4), 1, 4)),
    { most: cores - 1, from: null, says: `One of ${count(cores, "core")} stays free for you.` },
    ...coresFor(value("test_jobs_at_once")),
    {
      // Beside the other commands, or alone when every command is a test.
      most: Math.min((beside - places * SANDBOX) / (TEST_JOB - SANDBOX), beside / TEST_JOB),
      from: MEMORY,
      says: `${forHarness}. The runs and the other commands need some of it, and each test or build may need ${gigabytes(TEST_JOB)}.`,
    },
  ]);
  // A run works on one command at a time, so more runs than places would only wait for each other.
  const runs = places;
  const cron = Math.max(1, Math.floor(runs / 2));
  const others = Math.max(0, places - testJobs.most);
  const forModel = beside - others * SANDBOX - testJobs.most * TEST_JOB;
  const model = Math.floor(clamp(forModel, 0, total * MODEL_SHARE));

  const limits: Limits = {
    runs,
    sandboxes: sandboxes.most,
    test_jobs: testJobs.most,
    cron_jobs: cron,
    local_model_bytes: model < GIB ? 0 : model,
  };
  const because = (limit: Reason["limit"], text: string, from: string | null = null): Reason => ({
    limit,
    reading_id: from,
    text,
  });
  return {
    limits,
    reasons: [
      because("sandboxes", sandboxes.says, sandboxes.from),
      because("test_jobs", testJobs.says, testJobs.from),
      because(
        "runs",
        "A run works on one command at a time, so there is one run for each place in the sandbox.",
        sandboxes.from,
      ),
      because(
        "cron_jobs",
        "Half of the runs, so that your own work always finds a place.",
        sandboxes.from,
      ),
      because(
        "local_model_bytes",
        model < GIB
          ? `Nothing useful is left of ${gigabytes(total)} of memory when the runs, their commands and the tests work.`
          : `That much of ${gigabytes(total)} of memory is left when the runs, their commands and the tests work.`,
        MEMORY,
      ),
      ...(heat.before === null && heat.after === null
        ? [because(null, "This computer says nothing about its heat, so no limit depends on it.")]
        : []),
    ],
  };
}

const count = (number: number, what: string): string =>
  `${number} ${what}${number === 1 ? "" : "s"}`;

/** The lowest bound counts, and the first of equal ones, because a measurement says more than a rule. Never less than one. */
function lowest(isHot: boolean, bounds: readonly Bound[]): Bound {
  const [first, ...others] = bounds;
  if (first === undefined) throw new TypeError("a limit needs a bound");
  const bound = others.reduce((low, next) => (next.most < low.most ? next : low), first);
  const most = Math.max(1, Math.floor(bound.most));
  if (!isHot) return { ...bound, most };
  const says = `${bound.says} Half of it counts, because the computer was hot.`;
  return { ...bound, most: Math.ceil(most / 2), says };
}
