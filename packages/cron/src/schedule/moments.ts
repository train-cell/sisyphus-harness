/**
 * The planned moments of a trigger. A moment is an instant in UTC, and each belongs to one logical run.
 *
 * When clocks change (docs/guides/CRON.md):
 * - A job with fixed hours runs at the times of the clock on the wall. A time that is left out in spring runs at the first
 *   moment after the change; a time that comes twice in autumn runs the first time only.
 * - A job of every hour follows real time: it runs whenever the clock shows its minute, so no hour is missed or crowded.
 */
import type { ContractTypes } from "@harness/protocol";
import { type Expression, parseExpression } from "./expression.ts";
import type { Zone } from "./zone.ts";

export type Trigger = ContractTypes["CronTrigger"];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The local days of a schedule from the day of `wall` on, each as its midnight. */
function* daysFrom(expression: Expression, wall: number): Generator<number> {
  const { days, months, weekdays, isEitherDay } = expression;
  let day = Math.floor(wall / DAY_MS) * DAY_MS;
  for (;;) {
    const date = new Date(day);
    const month = date.getUTCMonth();
    if (!months.includes(month + 1)) {
      day = Date.UTC(date.getUTCFullYear(), month + 1, 1);
      continue;
    }
    const isDay = days.includes(date.getUTCDate());
    const isWeekday = weekdays.includes(date.getUTCDay());
    if (isEitherDay ? isDay || isWeekday : isDay && isWeekday) yield day;
    day += DAY_MS;
  }
}

function* fixedTimes(expression: Expression, zone: Zone, after: number): Generator<number> {
  let last = after;
  // An earlier local time than the one at `after` cannot come after it, because the first time counts.
  const wall = after + zone.offsetAt(after);
  for (const day of daysFrom(expression, wall)) {
    for (const hour of expression.hours) {
      for (const minute of expression.minutes) {
        const moment = zone.firstAt(day + hour * HOUR_MS + minute * MINUTE_MS);
        if (moment <= last) continue;
        last = moment;
        yield moment;
      }
    }
  }
}

function* everyHour(expression: Expression, zone: Zone, after: number): Generator<number> {
  let stretch = zone.stretchAt(after);
  let from = after + 1;
  for (;;) {
    const { offset, to } = stretch;
    for (const day of daysFrom(expression, from + offset)) {
      if (day - offset >= to) break;
      for (let hour = 0; hour < 24; hour += 1) {
        for (const minute of expression.minutes) {
          const moment = day + hour * HOUR_MS + minute * MINUTE_MS - offset;
          if (moment >= from && moment < to) yield moment;
        }
      }
    }
    from = to;
    stretch = zone.stretchAt(to);
  }
}

/** The planned moments after a moment, in order. A schedule has no end; a timer has at most one moment, an event none. */
export function* momentsAfter(trigger: Trigger, zone: Zone, after: number): Generator<number> {
  if (trigger.kind === "once") {
    const at = Date.parse(trigger.at_utc);
    if (at > after) yield at;
  } else if (trigger.kind === "cron_expression") {
    const expression = parseExpression(trigger.expression);
    const times = expression.hours.length === 24 ? everyHour : fixedTimes;
    yield* times(expression, zone, after);
  }
}

export function nextMoment(trigger: Trigger, zone: Zone, after: number): number | null {
  return momentsAfter(trigger, zone, after).next().value ?? null;
}

/** Whether a moment is one of the trigger's own. Any other was asked for by a person or an event. */
export function matches(trigger: Trigger, zone: Zone, moment: number): boolean {
  return nextMoment(trigger, zone, moment - 1) === moment;
}
