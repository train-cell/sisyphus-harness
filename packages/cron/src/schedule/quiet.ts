/** Quiet hours of a job: local times between which it does not start (plan §13). */
import type { ContractTypes } from "@harness/protocol";
import { CronError } from "../errors.ts";
import type { Zone } from "./zone.ts";

export type QuietHours = ContractTypes["QuietHours"];

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

const msOfDay = (text: string): number =>
  (Number(text.slice(0, 2)) * 60 + Number(text.slice(3))) * MINUTE_MS;

export function checkQuietHours(quiet: QuietHours): void {
  if (quiet.start_local === quiet.end_local) {
    throw new CronError(
      "ERR_CRON_QUIET_HOURS",
      `quiet hours from ${quiet.start_local} to ${quiet.end_local} say nothing; give two different times, or none`,
      "/quiet_hours",
    );
  }
}

/** The end of the quiet hours that a moment lies in, or null when it lies in none. The clock on the wall decides. */
export function quietUntil(
  quiet: QuietHours | null | undefined,
  zone: Zone,
  utc: number,
): number | null {
  if (quiet == null) return null;
  const length = (msOfDay(quiet.end_local) - msOfDay(quiet.start_local) + DAY_MS) % DAY_MS;
  let at = utc;
  for (;;) {
    const { offset, to } = zone.stretchAt(at);
    const sinceStart = (((at + offset - msOfDay(quiet.start_local)) % DAY_MS) + DAY_MS) % DAY_MS;
    if (sinceStart >= length) return at === utc ? null : at;
    const end = at + length - sinceStart;
    if (end <= to) return end;
    // The clocks change before the end, so the question is asked again there.
    at = to;
  }
}
