/**
 * The numbers with which a person sets the nightly work: when it begins, how long it may take (plan M6.5 point 3), and what it may spend on a
 * model that costs money (§10.5).
 */
import type { FlagValue, KnownFlag } from "../work/flags.ts";

const DEFAULT_HOUR = 3;
const DEFAULT_MINUTES = 240;
const [FEWEST_MINUTES, MOST_MINUTES] = [10, 720];

const isWhole = (value: FlagValue | undefined, least: number, most: number): boolean =>
  value?.kind === "number" &&
  Number.isInteger(value.value) &&
  value.value >= least &&
  value.value <= most;
const isHour = (value: FlagValue | undefined): boolean => isWhole(value, 0, 23);
const isMinutes = (value: FlagValue | undefined): boolean =>
  isWhole(value, FEWEST_MINUTES, MOST_MINUTES);

export const NIGHT_HOUR: KnownFlag = {
  flag_id: "daemon.night_hour",
  what: `The hour when the nightly work begins, local time, from 0 to 23 (${DEFAULT_HOUR} when nothing is set)`,
  off: { kind: "number", value: DEFAULT_HOUR },
  problem: (value) => (isHour(value) ? null : "must be a whole hour from 0 to 23"),
};

export const NIGHT_MINUTES: KnownFlag = {
  flag_id: "daemon.night_minutes",
  what: `So many minutes the nightly work may take in one night, all its steps together, from ${FEWEST_MINUTES} to ${MOST_MINUTES} (${DEFAULT_MINUTES} when nothing is set)`,
  off: { kind: "number", value: DEFAULT_MINUTES },
  problem: (value) =>
    isMinutes(value)
      ? null
      : `must be a whole number of minutes from ${FEWEST_MINUTES} to ${MOST_MINUTES}`,
};

const isDollars = (value: FlagValue | undefined): boolean =>
  value?.kind === "number" && Number.isFinite(value.value) && value.value >= 0;

/** The kernel takes a switch that begins with `trust.` from nobody but the owner, and this one gives away money of the owner. */
export const NIGHT_DOLLARS: KnownFlag = {
  flag_id: "trust.night_dollars",
  what: "So many dollars the night may spend in 30 days when it tries changes with a model that costs money or is not on this computer (0 when nothing is set: such a model is never asked at night)",
  off: { kind: "number", value: 0 },
  problem: (value) => (isDollars(value) ? null : "must be an amount of dollars, or 0"),
};

/** What the night may spend. Nothing, when nothing is set or something that is no amount. */
export const nightDollars = (value: FlagValue | undefined): number =>
  value !== undefined && isDollars(value) ? Number(value.value) : 0;

/** The hour that a person has set. The default when nothing is set, or something that is no hour. */
export const nightHour = (value: FlagValue | undefined): number =>
  value !== undefined && isHour(value) ? Number(value.value) : DEFAULT_HOUR;

/** How long one night may work. The default when nothing is set, or something that makes no sense. */
export const nightMinutes = (value: FlagValue | undefined): number =>
  value !== undefined && isMinutes(value) ? Number(value.value) : DEFAULT_MINUTES;
