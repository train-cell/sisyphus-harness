/** A schedule as a sentence in Greek or English. What has no simple sentence is shown as it is written. */
import type { Language } from "../say.ts";
import { type Expression, parseExpression } from "../schedule/expression.ts";
import type { Trigger } from "../schedule/moments.ts";
import type { Zone } from "../schedule/zone.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** 1970-01-04 was a Sunday. */
const SUNDAY = 3 * DAY_MS;
const LOCALE: Record<Language, string> = { el: "el", en: "en-GB" };
/** More times of a day than this are no list for a person. */
const MOST_TIMES = 6;

const two = (value: number): string => String(value).padStart(2, "0");
const clock = (hour = 0, minute = 0): string => `${two(hour)}:${two(minute)}`;

function named(wall: number, language: Language, parts: Intl.DateTimeFormatOptions): string {
  const format = new Intl.DateTimeFormat(LOCALE[language], { ...parts, timeZone: "UTC" });
  return format.format(wall).replaceAll(",", "");
}

const weekday = (day: number, language: Language): string =>
  named(SUNDAY + day * DAY_MS, language, { weekday: "long" });

const list = (items: readonly string[], language: Language): string => {
  const last = items.at(-1) ?? "";
  if (items.length < 2) return last;
  return `${items.slice(0, -1).join(", ")} ${language === "el" ? "και" : "and"} ${last}`;
};

/** The distance between the values, when it is the same between all of them. */
function stepOf(values: readonly number[]): number | null {
  const [first = 0, second = first] = values;
  const step = second - first;
  const isEven = values.every((value, index) => value === first + index * step);
  return isEven && step > 0 ? step : null;
}

/** "every 15 minutes", "every 2 hours", or null when it is a list of times. */
function rhythm(expression: Expression, language: Language): string | null {
  const { minutes, hours } = expression;
  const [minute = 0] = minutes;
  const [first = 0] = hours;
  const last = hours.at(-1) ?? 0;
  const isGreek = language === "el";
  const every = (count: number, one: readonly string[], more: readonly string[]): string => {
    const [greek, english] = count === 1 ? one : more;
    return isGreek ? `κάθε ${greek}` : `every ${english}`;
  };
  const window = (end: string): string =>
    `, ${clock(first, minute)} ${isGreek ? "έως" : "to"} ${end}`;

  const minuteStep = stepOf(minutes);
  if (minuteStep !== null && minute === 0 && minutes.length * minuteStep === 60) {
    const text = every(
      minuteStep,
      ["λεπτό", "minute"],
      [`${minuteStep} λεπτά`, `${minuteStep} minutes`],
    );
    if (hours.length === 24) return text;
    const isWindow = hours.length === 1 || stepOf(hours) === 1;
    return isWindow ? text + window(clock(last, minutes.at(-1))) : null;
  }
  const hourStep = stepOf(hours);
  if (minutes.length !== 1 || hourStep === null || hours.length < 3) return null;
  const text = every(hourStep, ["ώρα", "hour"], [`${hourStep} ώρες`, `${hourStep} hours`]);
  if (first !== 0 || hours.length * hourStep !== 24) return text + window(clock(last, minute));
  if (minute === 0) return text;
  return `${text}, ${isGreek ? `${minute} λεπτά μετά` : `${minute} minutes past`}`;
}

/** The days of a schedule, or null when they have no short name. */
function daysOf(
  expression: Expression,
  language: Language,
): { readonly text: string; readonly at?: string } | null {
  const { days, months, weekdays, isEitherDay } = expression;
  const isGreek = language === "el";
  const isAnyDay = days.length === 31;
  if (isEitherDay || (!isAnyDay && weekdays.length !== 7)) return null;
  if (weekdays.length !== 7) {
    if (months.length !== 12) return null;
    // The week of a person begins on Monday.
    const week = weekdays.map((day) => day || 7).sort((a, b) => a - b);
    const names = week.map((day) => weekday(day, language));
    if (week.length > 2 && stepOf(week) === 1) {
      return { text: `${names[0]} ${isGreek ? "έως" : "to"} ${names.at(-1)}` };
    }
    return { text: `${isGreek ? "κάθε" : "every"} ${list(names, language)}` };
  }
  if (isAnyDay) {
    return months.length === 12 ? { text: isGreek ? "κάθε μέρα" : "every day" } : null;
  }
  const [day = 1] = days;
  if (days.length > 1) return null;
  if (months.length === 12) {
    return isGreek
      ? { text: `κάθε μήνα στις ${day} του μήνα`, at: ", ώρα" }
      : { text: `every month on day ${day}` };
  }
  if (months.length > 1) return null;
  const wall = Date.UTC(2024, (months[0] ?? 1) - 1, day);
  const date = named(wall, language, { day: "numeric", month: "long" });
  return { text: isGreek ? `κάθε χρόνο, ${date}` : `every year on ${date}` };
}

function repeatedText(source: string, language: Language): string {
  const isGreek = language === "el";
  const expression = parseExpression(source);
  const plain = `${isGreek ? "με το πρόγραμμα" : "on the schedule"} ${expression.text}`;
  const days = daysOf(expression, language);
  if (days === null) return plain;
  const pace = rhythm(expression, language);
  const isEveryDay = days.text === "κάθε μέρα" || days.text === "every day";
  if (pace !== null) return isEveryDay ? pace : `${pace}, ${days.text}`;
  const times = expression.hours.flatMap((hour) =>
    expression.minutes.map((minute) => clock(hour, minute)),
  );
  if (times.length > MOST_TIMES) return plain;
  const at = days.at ?? (isGreek ? " στις" : " at");
  return `${days.text}${at} ${list(times, language)}`;
}

/** The moments of a proposal in one line. An event has none that anybody knows before. */
export function momentsText(
  trigger: Trigger,
  moments: readonly string[],
  language: Language,
): string {
  if (trigger.kind === "event")
    return language === "el" ? "κάθε φορά που συμβαίνει" : "each time it happens";
  if (moments.length > 0) return moments.join(" · ");
  return language === "el" ? "δεν μένει καμία στιγμή" : "no moment is left";
}

export function scheduleText(trigger: Trigger, zone: Zone, language: Language): string {
  const isGreek = language === "el";
  if (trigger.kind === "event") {
    return isGreek ? `όταν συμβεί «${trigger.event}»` : `when "${trigger.event}" happens`;
  }
  if (trigger.kind === "cron_expression") return repeatedText(trigger.expression, language);
  const at = Date.parse(trigger.at_utc);
  const wall = at + zone.offsetAt(at);
  const day = named(wall, language, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const time = new Date(wall).toISOString().slice(11, 16);
  return isGreek ? `μία φορά, ${day} στις ${time}` : `once, ${day} at ${time}`;
}
