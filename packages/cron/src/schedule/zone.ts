/// <reference lib="esnext.temporal" />
/**
 * A time zone as stretches of time with one distance to UTC. Within a stretch, local time runs as UTC does, so that a year of
 * moments needs only two or three questions to the time zone data of Node.
 */
import { CronError } from "../errors.ts";

/** A stretch of time from `from` up to, but not including, `to`, in which local time is UTC plus `offset` (milliseconds). */
export interface Stretch {
  readonly from: number;
  readonly to: number;
  readonly offset: number;
}

/** As the contract `CronJob` has it: a name, not a distance such as +03:00, which knows no summer time. */
const NAME = /^[A-Za-z][A-Za-z0-9_+-]{0,63}(\/[A-Za-z][A-Za-z0-9_+-]{0,63}){0,2}$/;

export class Zone {
  /** The name in its usual form, such as Europe/Athens. */
  readonly name: string;
  /** In the order of time and without holes. */
  readonly #stretches: Stretch[] = [];

  constructor(name: string) {
    try {
      if (!NAME.test(name) || name.endsWith("\n")) throw new RangeError("not a name");
      this.name = new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
    } catch {
      throw new CronError(
        "ERR_CRON_TIMEZONE",
        `"${name.slice(0, 64)}" is not a time zone; write one such as Europe/Athens`,
        "/timezone",
      );
    }
  }

  stretchAt(utc: number): Stretch {
    const known = this.#stretches.find((stretch) => stretch.from <= utc && utc < stretch.to);
    if (known !== undefined) return known;
    const at = Temporal.Instant.fromEpochMilliseconds(utc).toZonedDateTimeISO(this.name);
    const next = at.getTimeZoneTransition("next");
    const last = at.add({ nanoseconds: 1 }).getTimeZoneTransition("previous");
    const stretch: Stretch = {
      from: last?.epochMilliseconds ?? Number.NEGATIVE_INFINITY,
      to: next?.epochMilliseconds ?? Number.POSITIVE_INFINITY,
      offset: at.offsetNanoseconds / 1e6,
    };
    // The newest is asked for most often.
    this.#stretches.unshift(stretch);
    return stretch;
  }

  offsetAt(utc: number): number {
    return this.stretchAt(utc).offset;
  }

  /**
   * The moment at which a clock on the wall first shows `wall` (local time, counted as if it were UTC). A time that the clock leaves
   * out gives the moment of the change, when the clock already shows a later time.
   */
  firstAt(wall: number): number {
    // No zone is a whole day away from UTC, so the time comes after this.
    let stretch = this.stretchAt(wall - DAY_MS);
    while (stretch.to + stretch.offset <= wall) stretch = this.stretchAt(stretch.to);
    return Math.max(wall - stretch.offset, stretch.from);
  }
}

const DAY_MS = 86_400_000;

const known = new Map<string, Zone>();

/** The zone with this name. Its stretches are kept, because the same few zones are asked again and again. */
export function zoneOf(name: string): Zone {
  const zone = known.get(name) ?? new Zone(name);
  known.set(name, zone);
  return zone;
}

/** The local time of a moment, as a person reads it: 2026-12-24 09:00. */
export const localText = (utc: number, zone: Zone): string =>
  new Date(utc + zone.offsetAt(utc)).toISOString().slice(0, 16).replace("T", " ");
