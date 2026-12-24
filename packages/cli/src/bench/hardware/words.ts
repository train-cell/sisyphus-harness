/** A profile in the words of a person: first what may work at once and why, then what was measured. */
import type { AtOnce } from "@harness/protocol";
import { count, type Look as Screen, table, wrapped } from "../../show/look.ts";
import type { HardwareProfile, Reading } from "./numbers.ts";

type Limit = Exclude<keyof HardwareProfile["limits"], "local_model_bytes">;

const NAMES: Readonly<Record<string, string>> = {
  memory_total: "Memory",
  memory_free: "Memory free before",
  cpu_one_core: "Processor, one core",
  cpu_all_cores: "Processor, all cores",
  memory_speed: "Copy in memory",
  disk_write: "Disk, write and wait for it",
  disk_read: "Disk, read",
  process_start: "Start of a program",
  sandbox_start: "Start in the sandbox",
  ledger_commit: "Entry in the ledger",
  test_jobs_at_once: "Heavy programs at once",
  sandboxes_at_once: "Sandboxes at once",
  load_before: "Busy before, for each core",
  battery_before: "Battery before",
  battery_after: "Battery after",
};
const LIMITS: readonly (readonly [Limit, string])[] = [
  ["runs", "run"],
  ["sandboxes", "command"],
  ["test_jobs", "test or build"],
  ["cron_jobs", "scheduled job"],
];
const GB = 1024 ** 3;

const number = (value: number): string =>
  value.toLocaleString("en-US", { maximumFractionDigits: value < 100 ? 1 : 0 });

/** A value with its unit, short enough for a line. */
function amount(value: number, unit: Reading["unit"]): string {
  switch (unit) {
    case "bytes":
      return `${number(value / GB)} GB`;
    case "mb_per_second":
      return value >= 1000 ? `${number(value / 1000)} GB/s` : `${number(value)} MB/s`;
    case "million_steps_per_second":
      return value >= 1000
        ? `${number(value / 1000)} billion steps/s`
        : `${number(value)} million steps/s`;
    case "milliseconds":
      return `${number(value)} ms`;
    case "percent":
      return `${number(value)} %`;
    case "count":
      return number(value);
  }
}

/** For example `6 runs, 12 commands, 13 tests or builds and 3 scheduled jobs`. */
export function atOnceText(numbers: Pick<AtOnce, Limit>): string {
  const parts = LIMITS.map(([limit, one]) =>
    count(numbers[limit], one, one === "test or build" ? "tests or builds" : `${one}s`),
  );
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export function profileText(profile: HardwareProfile, screen: Screen): string {
  const { limits, reasons, readings, heat_after, power } = profile;
  const why = (limit: string) =>
    wrapped(reasons.find((reason) => reason.limit === limit)?.text ?? "", screen.width, "    ");
  const model = limits.local_model_bytes;
  const lines = LIMITS.flatMap(([limit, one]) => [
    screen.strong(
      count(limits[limit], one, one === "test or build" ? "tests or builds" : `${one}s`),
    ),
    screen.quiet(why(limit)),
  ]);
  const rows = readings.map(({ reading_id: id, value, unit, spread }) => {
    const name = NAMES[id] ?? id;
    if (value === null) return [name, "–", ""];
    return [name, amount(value, unit), spread ? `spread ${amount(spread, unit)}` : ""];
  });
  // Below the table, because a line of it would cut them. A reading without a value is named again.
  const others = reasons.flatMap(({ limit, reading_id: id, text }) => {
    if (limit !== null) return [];
    const isMissing = readings.some((one) => one.reading_id === id && one.value === null);
    return [isMissing ? `${NAMES[id ?? ""] ?? id}: ${text}` : text];
  });
  return [
    "This computer has room for, at once:",
    "",
    ...lines,
    screen.strong(
      model === null
        ? "A local model: nobody can say"
        : model === 0
          ? "No local model beside them"
          : `A local model of up to ${number(model / GB)} GB beside them`,
    ),
    screen.quiet(why("local_model_bytes")),
    "",
    "Measured:",
    "",
    table(rows, screen.width),
    `Heat: ${heat_after ?? "not known"}. Power: ${POWER[power]}.`,
    ...others.map((text) => wrapped(text, screen.width)),
  ].join("\n");
}

const POWER: Readonly<Record<HardwareProfile["power"], string>> = {
  none: "no battery",
  mains: "plugged in",
  battery: "from the battery",
  unknown: "not known",
};
