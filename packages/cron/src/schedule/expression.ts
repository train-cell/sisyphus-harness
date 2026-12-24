/**
 * Five-field schedules: minute, hour, day of the month, month and weekday, with ranges, steps, lists and names (plan §13). The
 * stored form has numbers only, as the contract `CronExpressionTrigger` wants it.
 */
import { CronError } from "../errors.ts";

export interface Expression {
  /** The form that is stored: single spaces, numbers in place of names. */
  readonly text: string;
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly days: readonly number[];
  /** 1 is January. */
  readonly months: readonly number[];
  /** 0 is Sunday. */
  readonly weekdays: readonly number[];
  /** Both the day of the month and the weekday are limited, so one of the two is enough (as cron has always done). */
  readonly isEitherDay: boolean;
}

interface Field {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly names?: readonly string[];
}

const MINUTE: Field = { name: "minute", min: 0, max: 59 };
const HOUR: Field = { name: "hour", min: 0, max: 23 };
const DAY: Field = { name: "day of the month", min: 1, max: 31 };
const MONTH: Field = {
  name: "month",
  min: 1,
  max: 12,
  names: "jan feb mar apr may jun jul aug sep oct nov dec".split(" "),
};
/** Sunday is 0 and also 7, so that a range can end with it. */
const WEEKDAY: Field = {
  name: "weekday",
  min: 0,
  max: 7,
  names: "sun mon tue wed thu fri sat".split(" "),
};

const MAX_LENGTH = 256;
/** February has its 29th in some years. */
const LONGEST = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const refuse = (message: string): never => {
  throw new CronError("ERR_CRON_EXPRESSION", message, "/trigger/expression");
};

function numberIn(field: Field, text: string, isEnd: boolean): number {
  const named = field.names?.indexOf(text.toLowerCase()) ?? -1;
  if (named >= 0) {
    // Friday to Sunday ends with day 7.
    return field === WEEKDAY && isEnd && named === 0 ? 7 : named + (field === MONTH ? 1 : 0);
  }
  const value = /^[0-9]{1,2}$/.test(text) ? Number(text) : Number.NaN;
  if (value >= field.min && value <= field.max) return value;
  return refuse(
    `the ${field.name} field holds "${text.slice(0, 20)}"; it takes ${field.min} to ${field.max}`,
  );
}

function parsePart(field: Field, part: string): { text: string; values: number[] } {
  const [range = "", stepText, ...more] = part.split("/");
  const [first = "", last, ...rest] = range.split("-");
  if (more.length > 0 || rest.length > 0) refuse(`the ${field.name} field holds "${part}"`);
  const isAll = range === "*";
  const from = isAll ? field.min : numberIn(field, first, false);
  let to = from;
  if (isAll) to = field === WEEKDAY ? 6 : field.max;
  else if (last !== undefined) to = numberIn(field, last, true);
  if (from > to) refuse(`the range ${range} of the ${field.name} field goes backwards`);
  let text = isAll ? "*" : String(from);
  if (last !== undefined) text += `-${to}`;
  if (stepText === undefined) return { text, values: span(from, to, 1) };
  if (!isAll && last === undefined) {
    refuse(`"${part}" has a step without a range; write ${first}-${field.max}/${stepText}`);
  }
  const step = /^[0-9]{1,2}$/.test(stepText) ? Number(stepText) : 0;
  if (step < 1 || step > field.max) {
    refuse(`the step in "${part}" of the ${field.name} field is 1 to ${field.max}`);
  }
  return { text: `${text}/${step}`, values: span(from, to, step) };
}

function span(from: number, to: number, step: number): number[] {
  const values: number[] = [];
  for (let value = from; value <= to; value += step) values.push(value);
  return values;
}

function parseField(field: Field, text: string): { text: string; values: number[] } {
  const parts = text.split(",").map((part) => parsePart(field, part));
  const values = parts.flatMap((part) => part.values);
  const known = new Set(field === WEEKDAY ? values.map((value) => value % 7) : values);
  return {
    text: parts.map((part) => part.text).join(","),
    values: [...known].sort((a, b) => a - b),
  };
}

export function parseExpression(source: string): Expression {
  if (source.length > MAX_LENGTH) refuse(`a schedule has at most ${MAX_LENGTH} characters`);
  const fields = source.trim().split(/\s+/);
  if (fields.length !== 5) {
    refuse("a schedule has five fields: minute, hour, day of the month, month and weekday");
  }
  const [minute = "", hour = "", day = "", month = "", weekday = ""] = fields;
  const minutes = parseField(MINUTE, minute);
  const hours = parseField(HOUR, hour);
  const days = parseField(DAY, day);
  const months = parseField(MONTH, month);
  const weekdays = parseField(WEEKDAY, weekday);
  const isEitherDay = !day.startsWith("*") && !weekday.startsWith("*");
  const firstDay = days.values[0] ?? 0;
  if (!isEitherDay && months.values.every((each) => firstDay > (LONGEST[each - 1] ?? 0))) {
    throw new CronError(
      "ERR_CRON_NEVER",
      `this schedule never comes: no month of it has a day ${firstDay}`,
      "/trigger/expression",
    );
  }
  return {
    text: [minutes, hours, days, months, weekdays].map((field) => field.text).join(" "),
    minutes: minutes.values,
    hours: hours.values,
    days: days.values,
    months: months.values,
    weekdays: weekdays.values,
    isEitherDay,
  };
}
