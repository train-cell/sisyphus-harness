/** The line of `doctor` about what this computer can do: the result in words, its age, or the command that measures (plan J1). */
import type { DoctorFine, DoctorLacks } from "@harness/bff/wire";
import { BRAND, type HardwareAnswer } from "@harness/protocol";
import { atOnceText } from "../bench/hardware/words.ts";
import { count } from "../show/look.ts";

const DAY = 24 * 60 * 60;
/** Disks fill up and batteries age, so after half a year the numbers are worth another look. They count until then and after it. */
const OLD = 180 * DAY;
const MEASURE = `${BRAND.command} bench hardware`;
const CAREFUL = "careful numbers are used";
const AGAIN = `measure again: ${MEASURE}`;

export interface Said {
  readonly state: "ok" | "limited";
  readonly says: string;
  /** The key of `says`, stable in every language (see the checks of the doctor). */
  readonly key: string;
  /** What the sentence is about (see the checks of the doctor). */
  readonly values: DoctorFine["measured.ok"] | DoctorLacks[LacksKey];
  readonly next?: string;
  readonly next_key?: string;
}
type LacksKey = Extract<keyof DoctorLacks, `measured.${string}`>;

/** The next step is to measure, each time. */
const lacks = <Key extends LacksKey>(
  key: Key,
  says: string,
  values: DoctorLacks[Key],
  next = AGAIN,
): Said => ({ state: "limited", says, key, values, next, next_key: `${key}.next` });

const NONE = `not measured, so ${CAREFUL}`;
const SOON = `less than a minute: ${MEASURE}`;
/** Nobody measured. Everything works, with careful numbers. */
export const NOT_MEASURED: Said = lacks(
  "measured.none",
  NONE,
  { at_once: null, commands: [MEASURE] },
  SOON,
);

/** The numbers are those that the kernel keeps to. The profile is what another program said, and it may say more. */
export function measuredText({ newest, is_damaged, limits }: HardwareAnswer): Said {
  const { runs, sandboxes, test_jobs, cron_jobs } = limits;
  const at_once = { runs, sandboxes, test_jobs, cron_jobs };
  const again = { at_once, commands: [MEASURE] };
  const numbers = `${atOnceText(limits)} at once`;
  const careful = (why: string) => `${why}, so ${CAREFUL}: ${numbers}`;
  if (is_damaged) return lacks("measured.damaged", careful("the measurement is damaged"), again);
  if (newest === null) return lacks("measured.none", `${NONE}: ${numbers}`, again, SOON);
  const { changed, age_seconds: age } = newest;
  if (changed.length > 0)
    return changed.every((name) => name === "os_version")
      ? lacks("measured.old_system", careful("measured before a new version of the system"), again)
      : lacks("measured.other_computer", careful("measured on another computer"), again);
  if (age === null)
    return lacks(
      "measured.clock",
      `${numbers}, measured at a time that has not come yet, because the clock was changed`,
      again,
    );
  const days = Math.floor(age / DAY);
  const when = days === 0 ? "today" : `${count(days, "day")} ago`;
  const says = `${numbers}, measured ${when}`;
  return age > OLD
    ? lacks("measured.old", says, { ...again, days })
    : { state: "ok", says, key: "measured.ok", values: { at_once, days } };
}
