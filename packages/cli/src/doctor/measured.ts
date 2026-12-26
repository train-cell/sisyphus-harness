/** The line of `doctor` about what this computer can do: the result in words, its age, or the command that measures (plan J1). */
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
  readonly next?: string;
  readonly next_key?: string;
}

/** Nobody measured. Everything works, with careful numbers. */
export const NOT_MEASURED: Said = {
  state: "limited",
  says: `not measured, so ${CAREFUL}`,
  key: "measured.none",
  next: `less than a minute: ${MEASURE}`,
  next_key: "measured.none.next",
};

/** The numbers are those that the kernel keeps to. The profile is what another program said, and it may say more. */
export function measuredText({ newest, is_damaged, limits }: HardwareAnswer): Said {
  const numbers = `${atOnceText(limits)} at once`;
  const careful = (key: string, why: string): Said => ({
    state: "limited",
    says: `${why}, so ${CAREFUL}: ${numbers}`,
    key,
    next: AGAIN,
    next_key: `${key}.next`,
  });
  if (is_damaged) return careful("measured.damaged", "the measurement is damaged");
  if (newest === null) return { ...NOT_MEASURED, says: `${NOT_MEASURED.says}: ${numbers}` };
  const { changed, age_seconds: age } = newest;
  if (changed.length > 0) {
    const isOnlySystem = changed.every((name) => name === "os_version");
    return careful(
      isOnlySystem ? "measured.old_system" : "measured.other_computer",
      isOnlySystem ? "measured before a new version of the system" : "measured on another computer",
    );
  }
  if (age === null)
    return {
      state: "limited",
      says: `${numbers}, measured at a time that has not come yet, because the clock was changed`,
      key: "measured.clock",
      next: AGAIN,
      next_key: "measured.clock.next",
    };
  const days = Math.floor(age / DAY);
  const when = days === 0 ? "today" : `${count(days, "day")} ago`;
  const says = `${numbers}, measured ${when}`;
  return age > OLD
    ? { state: "limited", says, key: "measured.old", next: AGAIN, next_key: "measured.old.next" }
    : { state: "ok", says, key: "measured.ok" };
}
