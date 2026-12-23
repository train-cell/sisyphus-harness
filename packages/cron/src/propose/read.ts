/**
 * Reads when a job runs from a sentence in Greek or English (plan §13: reminders in natural language). No model takes part, so the same
 * words always give the same schedule. What cannot be kept exactly is refused with a way on; what was guessed is a note. A person sees
 * the next moments and agrees before anything is saved.
 */
import { type Language, languageOf } from "../say.ts";
import type { Trigger } from "../schedule/moments.ts";
import type { Zone } from "../schedule/zone.ts";
import { PhraseError, type PhraseReason } from "./errors.ts";
import { explain, explainUneven, type Note } from "./explain.ts";
import {
  BEFORE_DAY,
  type DayPart,
  EVERY,
  fold,
  HOUR,
  MONTH,
  monthOf,
  NUMBER,
  numberOf,
  ORDINAL,
  PART,
  PLURAL_DAY,
  partOf,
  WEEKDAY,
  weekdayOf,
  word,
} from "./words.ts";

export interface Reading {
  readonly trigger: Trigger;
  /** The sentence without its schedule: the task. */
  readonly rest: string;
  readonly notes: readonly Note[];
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const LONGEST_TEXT = 20_000;
/** Read words are blanked with this sign, which no text uses, so that no pattern reaches over them. */
const READ = "\uE000";

const PART_TIME: Record<DayPart, string> = {
  morning: "09:00",
  noon: "12:00",
  afternoon: "17:00",
  evening: "20:00",
};
const ANY_TIME = "09:00";

/** Which days a schedule runs on, or the one day of a single run. */
type Days =
  | { readonly kind: "all" }
  | { readonly kind: "week"; readonly field: string }
  | { readonly kind: "month"; readonly day: number; readonly month?: number }
  | { readonly kind: "date"; readonly wall: number }
  /** The next day of this kind, today too if the hour has not passed. */
  | { readonly kind: "weekday"; readonly weekday: number; readonly isNext: boolean };

interface Time {
  readonly hour: number;
  readonly minute: number;
  /** A small hour without any word for the part of the day. */
  readonly isUnclear: boolean;
}

interface Step {
  readonly unit: "minutes" | "hours";
  readonly every: number;
  /** The first and the last hour, when the sentence names them. */
  window?: readonly [number, number];
}

const AMPM = "π\\.? ?μ\\.?|μ\\.? ?μ\\.?|a\\.?m\\.?|p\\.?m\\.?";
const IN_PART = `(?:το |τη |την |in the |at )?(?:${PART})`;
const TIME_TAIL = `(?: ?(?<ampm>${AMPM})(?![\\p{L}\\p{N}]))?(?: (?<part>${IN_PART})(?![\\p{L}\\p{N}]))?`;
const TIME_BODY =
  `(?:(?<phrase>half past|quarter past|quarter to) )?(?<hour>${HOUR})(?::(?<minute>[0-9]{2}))?(?: o'clock)?` +
  `(?: (?<add>και|παρα) (?<more>μιση|τεταρτο|[0-5]?[05])(?![\\p{L}\\p{N}:]))?${TIME_TAIL}`;
const AT = "στισ|στη|στην|στο|τισ|at|κατα τισ|by";

/** The names of groups may stand only once in a pattern. */
const unnamed = (source: string): string => source.replace(/\(\?<[a-z]+>/g, "(?:");

const pattern = (source: string): RegExp => new RegExp(source, "u");
const LIST = " ?, ?(?:και |and )?| και | and | & ";
const DAY_WORDS = `(?:(?:${BEFORE_DAY}) ){0,4}(?:${WEEKDAY})`;
const MONTH_WORD = "(?:του|καθε|of|every|each)(?: the| each| every)? (?:μηνα|month)";
const ANY_DAY_WORD = `${WEEKDAY}|weekdays?|weekends?|σαββατοκυριακ\\p{L}*|καθημερινεσ|[0-9]{1,2}(?:${ORDINAL})? (?:${MONTH})`;

const PATTERNS = {
  everyOther: pattern(
    word(
      `(?:every|each) (?:other|second) (?:day|week|month|year|${WEEKDAY})|(?:${EVERY}) (?:${NUMBER}) (?:days|weeks|months|years|μερεσ|ημερεσ|εβδομαδεσ|μηνεσ|χρονια)|καθε δευτερ[ηο] (?:μερα|ημερα|εβδομαδα|μηνα|${WEEKDAY})|(?:ημερα|μερα) παρα (?:ημερα|μερα)|biweekly|fortnightly|καθε δεκαπενθημερο`,
    ),
  ),
  nthWeekday: pattern(
    word(
      `(?:(?:${BEFORE_DAY}) ){0,4}(?:πρωτη|δευτερη|τριτη|τεταρτη|τελευταια|πρωτο|δευτερο|τριτο|τεταρτο|τελευταιο|first|second|third|fourth|last|[1-5](?:${ORDINAL})) (?:${WEEKDAY}) ${MONTH_WORD}`,
    ),
  ),
  lastDay: pattern(
    word(
      `(?:(?:${BEFORE_DAY}) ){0,4}(?:τελευταια|last) (?:μερα|ημερα|day) ${MONTH_WORD}|(?:στο )?τελοσ (?:του|καθε) μηνα|(?:at )?(?:the )?end of (?:the|every|each) month`,
    ),
  ),
  exception: pattern(
    word(
      `(?:εκτοσ|πλην|αλλα οχι|except|excluding|but not)(?: (?:απο|for|καθε|την|τη|τισ|το|τα|on|the))* (?:${ANY_DAY_WORD})`,
    ),
  ),
  until: pattern(
    word(
      `(?:μεχρι|εωσ|until|till)(?: (?:την|τη|τισ|το|τον|on|the))* (?:${ANY_DAY_WORD}|(?:${MONTH}) [0-9]{1,2}|[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}/[0-9]{1,2})`,
    ),
  ),
  shortStep: pattern(
    word(
      `(?:${EVERY}) (?:(?<half>μιση ωρα|μισαωρο|half(?: an)? hour)|(?<quarter>(?:ενα )?τεταρτο|quarter(?: of an)? hour)|(?:(?<count>${NUMBER}) )?(?<unit>λεπτο|λεπτα|minutes?|mins?|ωρα|ωρεσ|hours?|hrs?))`,
    ),
  ),
  window: pattern(
    word(
      `(?:απο|from|between)(?: τισ| τη| την)? (?<from>${unnamed(TIME_BODY)}) (?:μεχρι|εωσ|ωσ|to|until|till|and|και|-)(?: τισ| τη| την)? (?<to>${unnamed(TIME_BODY)})`,
    ),
  ),
  relative: pattern(
    word(
      `(?:σε|μετα απο|in|after) (?:(?<half>μιση ωρα|μισαωρο|half an hour)|(?<count>${NUMBER}) (?<unit>λεπτο|λεπτα|minutes?|mins?|ωρα|ωρεσ|hours?|hrs?|μερα|μερεσ|ημερα|ημερεσ|days?|εβδομαδα|εβδομαδεσ|weeks?)(?: (?:και|and) (?:(?<halfMore>μιση|a half)|(?<more>[0-9]{1,2}) (?:λεπτα|minutes)))?)`,
    ),
  ),
  isoDate: pattern(word(`(?:(?:στισ|on) )?(?<year>[0-9]{4})-(?<month>[0-9]{2})-(?<day>[0-9]{2})`)),
  slashDate: pattern(
    word(`(?:(?:στισ|την|on) )?(?<day>[0-9]{1,2})/(?<month>[0-9]{1,2})(?:/(?<year>[0-9]{4}))?`),
  ),
  dayMonth: pattern(
    word(
      `(?<before>(?:(?:${BEFORE_DAY}|every year on|each year on|καθε χρονο,?) ){0,4})(?:(?<day>[0-9]{1,2}|πρωτη)(?:${ORDINAL})?(?: of)? (?<month>${MONTH})|(?<monthFirst>${MONTH}) (?<dayLast>[0-9]{1,2})(?:${ORDINAL})?)(?:,? (?<year>[0-9]{4}))?(?<after> (?:καθε χρονο|καθε ετοσ|every year|each year))?`,
    ),
  ),
  dayOfMonth: pattern(
    word(
      `(?:(?:${BEFORE_DAY}) ){0,4}(?<day>[0-9]{1,2}|πρωτη|first)(?: ?(?:${ORDINAL}))?(?: μερα| ημερα| day)? ${MONTH_WORD}`,
    ),
  ),
  /** The number is a day when it is written as one, or when a time comes after it. */
  monthDay: pattern(
    word(
      `(?:καθε μηνα|every month|each month|monthly)(?: (?:στισ|την|τη|on|the))*(?: (?<ordinal>[0-9]{1,2}) ?(?:${ORDINAL})(?![\\p{L}\\p{N}])| (?<plain>[0-9]{1,2})(?= (?:${AT}|το|τα) ))`,
    ),
  ),
  month: pattern(word("καθε μηνα|every month|each month")),
  weekRange: pattern(
    word(
      `(?:(?:απο|from) )?(?:(?:${BEFORE_DAY}) ){0,4}(?<first>${WEEKDAY})(?: (?:εωσ|μεχρι|ωσ|με|to|through|thru|till|until) | ?[-–] ?)(?:(?:${BEFORE_DAY}) ){0,4}(?<last>${WEEKDAY})`,
    ),
  ),
  workdays: pattern(
    word(
      `(?:(?:${BEFORE_DAY}) ){0,4}(?:weekdays?|workdays?|working days?|business days?|εργασιμ\\p{L}*(?: η?μερ(?:α|εσ))?)|(?:καθε|τισ|στισ) καθημεριν(?:εσ|η)`,
    ),
  ),
  weekend: pattern(word(`(?:(?:${BEFORE_DAY}) ){0,4}(?:weekends?|σαββατοκυριακ\\p{L}*)`)),
  weekdays: pattern(word(`${DAY_WORDS}(?:(?:${LIST})${DAY_WORDS})*`)),
  oneDay: pattern(
    word(
      `(?:(?:for|on|για) )?(?:(?<today>σημερα|today)|(?<tonight>αποψε|tonight)|(?<tomorrow>αυριο|tomorrow)|(?<after>μεθαυριο|(?:the )?day after tomorrow))(?: (?<part>${IN_PART})(?![\\p{L}\\p{N}]))?`,
    ),
  ),
  daily: pattern(word(`(?:${EVERY}) (?:single )?(?:(?:μερα|ημερα|day)|(?<part>${PART}))`)),
  week: pattern(word("καθε εβδομαδα|every week|each week")),
  /** These describe a task as often as a schedule, so they count only when nothing else does. */
  looseDaily: pattern(word("daily|καθημερινα")),
  looseHourly: pattern(word("hourly")),
  looseMonthly: pattern(word("monthly|μηνιαια")),
  looseWeekly: pattern(word("weekly|εβδομαδιαια")),
  times: pattern(
    word(
      `(?:(?:${AT}|@) )(?<list>${unnamed(TIME_BODY)}(?:(?:${LIST})(?:(?:${AT}) )?${unnamed(TIME_BODY)})*)`,
    ),
  ),
  bareTime: pattern(
    word(
      `(?<list>[0-9]{1,2}(?::[0-9]{2} ?(?:${AMPM})?|(?::[0-9]{2})? ?(?:${AMPM})|(?::[0-9]{2})? ${IN_PART}))`,
    ),
  ),
  noon: pattern(
    word("(?:(?:at|το|τα|στισ|κατα το) )?(?:(?<noon>noon|midday|μεσημερι)|midnight|μεσανυχτα)"),
  ),
  lonePart: pattern(word(`(?:in the |το |τη |την )(?<part>${PART})`)),
  /** What must not be left over, because it would change the schedule. */
  secondSchedule: pattern(
    word(
      `(?:${EVERY}) (?:${WEEKDAY}|μερα|ημερα|day|ωρα|hour|μηνα|month|εβδομαδα|week)|(?:${AT}|απο τισ|from) [0-9]{1,2}(?::[0-9]{2}|(?::[0-9]{2})? ?(?:${AMPM})| ${IN_PART}|(?! \\p{L}))`,
    ),
  ),
  leftoverDay: pattern(
    word(`${DAY_WORDS}|(?:για |for )?(?:σημερα|αποψε|αυριο|μεθαυριο|today|tonight|tomorrow)`),
  ),
} as const;
type PatternName = keyof typeof PATTERNS;

type Found = Readonly<Record<string, string | undefined>>;

class Reader {
  readonly notes: Note[] = [];
  readonly #source: string;
  readonly #language: Language;
  readonly #now: number;
  readonly #zone: Zone;
  /** The folded text, blank where it was read. */
  #open: string;
  /** The words of the last match, as the person wrote them. */
  #said = "";
  #part: DayPart | undefined;

  constructor(source: string, now: number, zone: Zone) {
    this.#source = source;
    this.#language = languageOf(source);
    this.#now = now;
    this.#zone = zone;
    this.#open = fold(source);
  }

  read(): Reading {
    this.#refuseWhatCannotBe();
    const soon = this.#relative();
    const step = soon === undefined ? this.#step() : undefined;
    const days = soon?.days ?? this.#days(step !== undefined);
    if (soon?.moment !== undefined) return this.#done(this.#once(soon.moment));
    const trigger =
      step === undefined ? this.#atTimes(days) : this.#stepped(step, days ?? { kind: "all" });
    return this.#done(trigger);
  }

  /** Finds a pattern in what was not read yet, and marks it as read. */
  #take(name: PatternName): Found | undefined {
    const match = this.#find(name);
    if (match === undefined) return undefined;
    const { index, 0: text } = match;
    this.#open =
      this.#open.slice(0, index) + READ.repeat(text.length) + this.#open.slice(index + text.length);
    return { ...match.groups, all: text };
  }

  #find(name: PatternName): RegExpExecArray | undefined {
    const match = PATTERNS[name].exec(this.#open);
    if (match === null) return undefined;
    this.#said = this.#source.slice(match.index, match.index + match[0].length).trim();
    return match;
  }

  #refuse(reason: PhraseReason, what = this.#said): never {
    throw new PhraseError(reason, explain(reason, this.#language, what));
  }

  #refuseWhatCannotBe(): void {
    const never = [
      ["everyOther", "every_other"],
      ["nthWeekday", "nth_weekday"],
      ["lastDay", "last_day"],
      ["exception", "exception"],
    ] as const;
    for (const [name, reason] of never) {
      if (this.#find(name) !== undefined) this.#refuse(reason);
    }
  }

  /** "In 20 minutes" is a moment; "in 3 days" is a day, and its time may follow. */
  #relative(): { days?: Days; moment?: number } | undefined {
    const found = this.#take("relative");
    if (found === undefined) return undefined;
    if (found.half !== undefined) return { moment: this.#now + HOUR_MS / 2 };
    const count = numberOf(found.count ?? "");
    const unit = found.unit ?? "";
    if (/^(?:λεπτ|min)/.test(unit)) return { moment: this.#now + count * MINUTE_MS };
    if (/^(?:ωρ|h)/.test(unit)) {
      const more = found.halfMore === undefined ? Number(found.more ?? 0) : 30;
      return { moment: this.#now + count * HOUR_MS + more * MINUTE_MS };
    }
    const wall = this.#today() + count * (/^(?:εβδ|week)/.test(unit) ? 7 : 1) * DAY_MS;
    const days: Days = { kind: "date", wall };
    if (this.#find("times") !== undefined || this.#find("bareTime") !== undefined) return { days };
    const time = (this.#now + this.#zone.offsetAt(this.#now)) % DAY_MS;
    return { moment: this.#zone.firstAt(wall + time) };
  }

  /** The midnight at which this day began, on the clock on the wall. */
  #today(): number {
    const wall = this.#now + this.#zone.offsetAt(this.#now);
    return Math.floor(wall / DAY_MS) * DAY_MS;
  }

  #step(): Step | undefined {
    const found = this.#take("shortStep");
    if (found === undefined) return undefined;
    const said = this.#said;
    let count = numberOf(found.count ?? "1");
    let unit: Step["unit"] = /^(?:ωρ|h)/.test(found.unit ?? "") ? "hours" : "minutes";
    if (found.half !== undefined) count = 30;
    if (found.quarter !== undefined) count = 15;
    if (unit === "hours" && !Number.isInteger(count)) {
      count *= 60;
      unit = "minutes";
    }
    if (unit === "minutes" && count >= 60 && count % 60 === 0) {
      count /= 60;
      unit = "hours";
    }
    const whole = unit === "minutes" ? 60 : 24;
    if (count < 1 || whole % count !== 0) {
      const steps = Array.from({ length: whole }, (_, index) => index + 1);
      const fitting = steps.filter((each) => whole % each === 0);
      const below = fitting.findLast((each) => each < count);
      const above = fitting.find((each) => each > count);
      const nearest = [below, above].filter((each) => each !== undefined);
      throw new PhraseError("uneven", explainUneven(said, unit, nearest, this.#language));
    }
    const step: Step = { unit, every: count };
    const window = this.#take("window");
    if (window === undefined) return step;
    const from = this.#time(window.from ?? "");
    const to = this.#time(window.to ?? "");
    if (from.minute !== 0 || to.minute !== 0 || from.hour >= to.hour) this.#refuse("window");
    return { ...step, window: [from.hour, to.hour] };
  }

  /** The first day in the sentence counts. A second one is found when everything is read. */
  #days(hasStep: boolean): Days | undefined {
    let first: { name: PatternName; index: number; read: (found: Found) => Days } | undefined;
    for (const [name, read] of this.#kinds) {
      const index = this.#find(name)?.index;
      if (index !== undefined && index < (first?.index ?? Number.POSITIVE_INFINITY)) {
        first = { name, index, read };
      }
    }
    if (first === undefined) return hasStep ? undefined : this.#loose();
    const before = this.#open.slice(0, first.index);
    const found = this.#take(first.name);
    if (found === undefined) return undefined;
    if (/(?:μεχρι|εωσ|until|till) $/.test(before)) this.#refuse("until");
    return first.read(found);
  }

  /** All ways to name days. Of two that begin at the same word, the one that comes first here says more. */
  readonly #kinds: readonly (readonly [PatternName, (found: Found) => Days])[] = [
    [
      "isoDate",
      (found) => this.#calendarDay(Number(found.day), Number(found.month), Number(found.year)),
    ],
    ["slashDate", (found) => this.#slashDay(found)],
    ["dayMonth", (found) => this.#dayMonth(found)],
    ["dayOfMonth", (found) => this.#dayOfMonth(found)],
    ["monthDay", (found) => this.#dayOfMonth(found)],
    ["month", () => this.#refuse("month_day")],
    [
      "weekRange",
      ({ first = "", last = "" }) => ({
        kind: "week",
        field: weekField(weekdayOf(first), weekdayOf(last)),
      }),
    ],
    ["workdays", () => ({ kind: "week", field: "1-5" })],
    ["weekend", (found) => this.#weekend(found)],
    ["weekdays", (found) => this.#weekdays(found)],
    ["oneDay", (found) => this.#oneDay(found)],
    [
      "daily",
      ({ part = "" }) => {
        this.#part = partOf(part);
        return { kind: "all" };
      },
    ],
    ["week", () => this.#refuse("week_day")],
  ];

  #dayMonth(found: Found): Days {
    const said = found.day ?? found.dayLast ?? "";
    const day = said === "πρωτη" ? 1 : Number(said);
    const month = monthOf(found.month ?? found.monthFirst ?? "");
    const isYearly = found.after !== undefined || isEvery(found.before);
    if (!isYearly) {
      return this.#calendarDay(day, month, found.year === undefined ? null : Number(found.year));
    }
    this.#checkDay(day, month, 2024);
    if (day === 29 && month === 2) this.notes.push({ kind: "leap_day" });
    return { kind: "month", day, month };
  }

  #slashDay(found: Found): Days {
    let [day, month] = [Number(found.day), Number(found.month)];
    // Greek has the day first. English has both orders, so only a number that is no month decides.
    if (this.#language === "en" && day !== month) {
      if (day <= 12 && month <= 12) this.#refuse("date_order");
      if (month > 12) [day, month] = [month, day];
    }
    return this.#calendarDay(day, month, found.year === undefined ? null : Number(found.year));
  }

  #checkDay(day: number, month: number, year: number): number {
    const wall = Date.UTC(year, month - 1, day);
    const date = new Date(wall);
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) this.#refuse("date");
    return wall;
  }

  /** Without a year it is the next such day. */
  #calendarDay(day: number, month: number, year: number | null): Days {
    if (year !== null) return { kind: "date", wall: this.#checkDay(day, month, year) };
    this.#checkDay(day, month, 2024);
    const today = this.#today();
    for (let next = new Date(today).getUTCFullYear(); ; next += 1) {
      const wall = Date.UTC(next, month - 1, day);
      if (wall >= today && new Date(wall).getUTCDate() === day) return { kind: "date", wall };
    }
  }

  #dayOfMonth(found: Found): Days {
    const said = found.day ?? found.ordinal ?? found.plain ?? "";
    const day = /^[0-9]/.test(said) ? Number(said) : 1;
    this.#checkDay(day, 1, 2024);
    if (day > 28) this.notes.push({ kind: "short_months", day });
    return { kind: "month", day };
  }

  #weekend(found: Found): Days {
    const isRepeated = /(?:σαββατοκυριακα|weekends)$/.test(found.all ?? "") || isEvery(found.all);
    return isRepeated ? { kind: "week", field: "0,6" } : this.#refuse("which_day");
  }

  #weekdays({ all = "" }: Found): Days {
    const names = [...all.matchAll(new RegExp(word(WEEKDAY), "gu"))].map(([name]) => name);
    const days = [...new Set(names.map(weekdayOf))].sort((a, b) => a - b);
    const isRepeated =
      days.length > 1 || names.some((name) => PLURAL_DAY.test(name)) || isEvery(all);
    if (isRepeated) return { kind: "week", field: days.join(",") };
    const isNext = pattern(word("next|επομεν\\p{L}*")).test(all);
    return { kind: "weekday", weekday: days[0] ?? 0, isNext };
  }

  #oneDay(found: Found): Days {
    this.#part = found.tonight === undefined ? partOf(found.part ?? "") : "evening";
    let ahead = 0;
    if (found.tomorrow !== undefined) ahead = 1;
    if (found.after !== undefined) ahead = 2;
    return { kind: "date", wall: this.#today() + ahead * DAY_MS };
  }

  #loose(): Days | undefined {
    if (this.#take("looseDaily") !== undefined) return { kind: "all" };
    if (this.#find("looseWeekly") !== undefined) this.#refuse("week_day");
    if (this.#find("looseMonthly") !== undefined) this.#refuse("month_day");
    return undefined;
  }

  /** One time in words, of which the whole text is a time. */
  #time(text: string): Time {
    const found = pattern(`^${TIME_BODY}$`).exec(text.trim())?.groups ?? {};
    const refuse = () => this.#refuse("time");
    let hour = numberOf(found.hour ?? "");
    let minute = Number(found.minute ?? 0);
    const { ampm, phrase } = found;
    const isPm = ampm !== undefined && /^[μp]/.test(ampm);
    const part = partOf(found.part ?? "") ?? (ampm === undefined ? this.#part : undefined);
    if (!(hour <= 23) || minute > 59) return refuse();
    if (ampm !== undefined) {
      if (hour < 1 || hour > 12) return refuse();
      hour = (hour % 12) + (isPm ? 12 : 0);
    } else if (part !== undefined) hour = hourIn(part, hour);
    const more = found.more ?? phrase?.split(" ")[0];
    if (more !== undefined) {
      if (/^(?:μιση|half)$/.test(more)) minute = 30;
      else minute = /^[0-9]/.test(more) ? Number(more) : 15;
      if (found.add === "παρα" || phrase === "quarter to") {
        minute = 60 - minute;
        hour = (hour + 23) % 24;
      }
    }
    const isUnclear =
      hour >= 1 &&
      hour <= 6 &&
      ampm === undefined &&
      part === undefined &&
      !/^0|:/.test(text.trim());
    return { hour, minute, isUnclear };
  }

  #times(): Time[] {
    const found = this.#take("times") ?? this.#take("bareTime");
    if (found !== undefined) {
      // A list is cut where a new time begins. "9 and 20" in Greek is one time.
      const one = new RegExp(
        `(?:^|${LIST})(?:(?:${AT}) )?(${unnamed(TIME_BODY)})(?=$|${LIST})`,
        "gu",
      );
      const said = found.list ?? "";
      return [...said.matchAll(one)].map((match) => this.#time(match[1] ?? ""));
    }
    const noon = this.#take("noon");
    if (noon !== undefined) {
      return [{ hour: noon.noon === undefined ? 0 : 12, minute: 0, isUnclear: false }];
    }
    this.#part ??= partOf(this.#take("lonePart")?.part ?? "");
    return [];
  }

  #atTimes(days: Days | undefined): Trigger {
    const times = this.#times();
    if (days === undefined && times.length === 0) {
      if (this.#take("looseHourly") !== undefined) return repeated("0 * * * *");
      this.#refuse("no_time");
    }
    if (times.length === 0) {
      const time = this.#part === undefined ? ANY_TIME : PART_TIME[this.#part];
      // Noon is a time of its own.
      if (this.#part !== "noon") this.notes.push({ kind: "time_assumed", time });
      times.push({ ...clockOf(time), isUnclear: false });
    }
    const unclear = times.find((time) => time.isUnclear);
    if (unclear !== undefined) this.notes.push({ kind: "hour_unclear", time: textOf(unclear) });
    if (days === undefined || days.kind === "date" || days.kind === "weekday") {
      const [time, ...more] = times;
      if (time === undefined || more.length > 0) this.#refuse("two_times");
      return this.#once(this.#momentOf(days, time));
    }
    const minutes = new Set(times.map((time) => time.minute));
    if (minutes.size > 1) this.#refuse("two_times");
    const hours = [...new Set(times.map((time) => time.hour))].sort((a, b) => a - b);
    return repeated(`${[...minutes].join()} ${hours.join(",")} ${dayFields(days)}`);
  }

  #momentOf(days: Extract<Days, { kind: "date" | "weekday" }> | undefined, time: Time): number {
    const ofDay = time.hour * HOUR_MS + time.minute * MINUTE_MS;
    if (days?.kind === "date") return this.#zone.firstAt(days.wall + ofDay);
    const today = this.#today();
    for (let wall = today; ; wall += DAY_MS) {
      const moment = this.#zone.firstAt(wall + ofDay);
      const isDay = days === undefined || new Date(wall).getUTCDay() === days.weekday;
      const isLater = days?.kind === "weekday" && days.isNext ? wall > today : moment > this.#now;
      if (isDay && isLater) return moment;
    }
  }

  #once(moment: number): Trigger {
    if (moment <= this.#now) {
      const wall = new Date(moment + this.#zone.offsetAt(moment)).toISOString();
      this.#refuse("past", wall.slice(0, 16).replace("T", " "));
    }
    return { kind: "once", at_utc: new Date(moment).toISOString() };
  }

  #stepped(step: Step, days: Days): Trigger {
    if (days.kind === "date" || days.kind === "weekday") this.#refuse("two_schedules");
    const { every, window } = step;
    const by = every === 1 ? "" : `/${every}`;
    if (step.unit === "minutes") {
      const hours = window === undefined ? "*" : `${window[0]}-${window[1] - 1}`;
      return repeated(`*${by} ${hours} ${dayFields(days)}`);
    }
    if (every === 24) return this.#atTimes(days);
    const hours = window === undefined ? "*" : `${window[0]}-${window[1]}`;
    return repeated(`0 ${hours}${by} ${dayFields(days)}`);
  }

  #done(trigger: Trigger): Reading {
    if (this.#find("until") !== undefined) this.#refuse("until");
    if (this.#find("secondSchedule") !== undefined) this.#refuse("two_schedules");
    if (this.#find("leftoverDay") !== undefined) {
      this.notes.push({ kind: "unread", text: this.#said });
    }
    let rest = "";
    for (let index = 0; index < this.#open.length; index += 1) {
      rest += this.#open[index] === READ ? READ : this.#source[index];
    }
    rest = rest
      .replace(/\s*\uE000[\uE000\s,:;.–-]*/gu, (_, at: number) => (at === 0 ? "" : " "))
      .replace(/\s+/g, " ")
      .trim();
    return { trigger, rest, notes: this.notes };
  }
}

const isEvery = (text = ""): boolean => pattern(word(EVERY)).test(text);
const repeated = (expression: string): Trigger => ({ kind: "cron_expression", expression });
const two = (value: number): string => String(value).padStart(2, "0");
const textOf = (time: Time): string => `${two(time.hour)}:${two(time.minute)}`;
const clockOf = (time: string) => ({
  hour: Number(time.slice(0, 2)),
  minute: Number(time.slice(3)),
});

/** "5 in the afternoon" is 17; "12 at night" is 0; "3 at night" is 3. */
function hourIn(part: DayPart, hour: number): number {
  if (hour === 0 || hour > 12) return hour;
  if (part === "morning") return hour % 12;
  if (part === "evening") return hour === 12 ? 0 : hour + (hour >= 6 ? 12 : 0);
  if (part === "noon") return hour <= 4 ? hour + 12 : hour;
  return (hour % 12) + 12;
}

/** Friday to Sunday is 5-7. A stretch over the end of the week is a list. */
function weekField(first: number, last: number): string {
  const end = last === 0 ? 7 : last;
  if (first <= end) return first === end ? String(first) : `${first}-${end}`;
  const days: number[] = [];
  for (let day = first; day !== last; day = (day + 1) % 7) days.push(day);
  return [...days, last].sort((a, b) => a - b).join(",");
}

function dayFields(days: Exclude<Days, { kind: "date" | "weekday" }>): string {
  if (days.kind === "all") return "* * *";
  if (days.kind === "week") return `* * ${days.field}`;
  return `${days.day} ${days.month ?? "*"} *`;
}

export function readSchedule(text: string, at: { now: number; zone: Zone }): Reading {
  const source = text.normalize("NFC").replaceAll(READ, " ");
  if (source.length > LONGEST_TEXT) {
    const language = languageOf(source);
    throw new PhraseError("too_long", explain("too_long", language, ""));
  }
  return new Reader(source, at.now, at.zone).read();
}
