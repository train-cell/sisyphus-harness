/**
 * Until when the person is away, as they write it: `45m`, `10h`, `3d`, a time of the day such as `18:30`, or a date with its time. Anything else is
 * refused with these examples: a time that is guessed would keep the computer awake for the wrong night.
 */
import { UsageError } from "../errors.ts";

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/** What `away on` takes without `--until`: a night, as the page of the settings has it. */
export const USUAL_MS = 10 * UNIT_MS.h;

export const UNTIL_FORMS = "45m, 10h, 3d, 18:30 or 2026-12-31T09:00";

/** The moment that the words mean, seen from `now`. A time of the day is the next one that comes, on the clock of this computer. */
export function untilOf(text: string | undefined, now: Date): Date {
  if (text === undefined) return new Date(now.getTime() + USUAL_MS);
  const said = text.trim();
  const span = /^(\d{1,5})([mhd])$/.exec(said);
  if (span !== null)
    return new Date(now.getTime() + Number(span[1]) * UNIT_MS[span[2] as keyof typeof UNIT_MS]);
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(said);
  if (clock !== null) {
    const at = new Date(now.getTime());
    at.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return at;
  }
  // A date needs its time: a day alone would mean its first minute in one zone and another day in the next.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?$/.test(said)) {
    const at = new Date(said.replace(" ", "T"));
    if (!Number.isNaN(at.getTime())) return at;
  }
  throw new UsageError(`--until takes a time like ${UNTIL_FORMS}, not "${said}"`);
}
