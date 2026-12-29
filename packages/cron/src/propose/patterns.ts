/**
 * The patterns with which a sentence is read. They work on folded text (`words.ts`): lower case, without accents, with one sigma. None
 * of them may repeat without a limit over a part that can match in two ways, because a sentence has up to 20,000 characters.
 */
import { BEFORE_DAY, EVERY, HOUR, MONTH, NUMBER, ORDINAL, PART, WEEKDAY, word } from "./words.ts";

const AMPM = "π\\.? ?μ\\.?|μ\\.? ?μ\\.?|a\\.?m\\.?|p\\.?m\\.?";
const IN_PART = `(?:το |τη |την |in the |at )?(?:${PART})`;
const TIME_TAIL = `(?: ?(?<ampm>${AMPM})(?![\\p{L}\\p{N}]))?(?: (?<part>${IN_PART})(?![\\p{L}\\p{N}]))?`;
export const TIME_BODY =
  `(?:(?<phrase>half past|quarter past|quarter to) )?(?<hour>${HOUR})(?::(?<minute>[0-9]{2}))?(?: o'clock)?` +
  `(?: (?<add>και|παρα) (?<more>μιση|τεταρτο|[0-5]?[05])(?![\\p{L}\\p{N}:]))?${TIME_TAIL}`;
export const AT = "στισ|στη|στην|στο|τισ|at|at about|at around|κατα τισ|by";

/** The names of groups may stand only once in a pattern. */
export const unnamed = (source: string): string => source.replace(/\(\?<[a-z]+>/g, "(?:");

export const pattern = (source: string): RegExp => new RegExp(source, "u");
/** Read words are blanked with this sign, which no text uses, so that no pattern reaches over them. */
export const READ = "\uE000";
export const LIST = " ?, ?(?:και |and )?| και | and | & ";
const DAY_WORDS = `(?:(?:${BEFORE_DAY}) ){0,4}(?:${WEEKDAY})`;
const MONTH_WORD = "(?:του|καθε|of|every|each)(?: the| each| every)? (?:μηνα|month)";
const ANY_DAY_WORD = `${WEEKDAY}|weekdays?|weekends?|σαββατοκυριακ\\p{L}*|καθημερινεσ|[0-9]{1,2}(?:${ORDINAL})? (?:${MONTH})`;

const ONE_DAY = `${WEEKDAY}|σημερα|αποψε|αυριο|μεθαυριο|today|tonight|tomorrow|(?:the )?day after tomorrow|[0-9]{1,2}(?:${ORDINAL})? (?:${MONTH})`;
const A_TIME = `(?:${AT}) ${unnamed(TIME_BODY)}`;
const OR = " (?:η|ειτε|or) ";
/** Right behind what was read, so that it belongs to the schedule and not to the task. */
const behind = (source: string): string => `${READ}[ ,]{0,2}(?<what>${word(source)})`;

export const PATTERNS = {
  /** One of two. "Η" without its accent looks like "or", so a day or a time has to stand on both sides. */
  either: pattern(
    word(
      `(?:${ONE_DAY})(?: ${A_TIME})?${OR}(?:(?:${BEFORE_DAY}) ){0,4}(?:${ONE_DAY})|${A_TIME}${OR}(?:(?:${AT}) )?${unnamed(TIME_BODY)}`,
    ),
  ),
  negated: pattern(
    word(
      `(?:οχι|ποτε|never|not) (?:(?:${BEFORE_DAY}) ){0,4}(?:${ONE_DAY}|${PART}|μερα|ημερα|days?|weekdays?|weekends?|καθημερινεσ|σαββατοκυριακ\\p{L}*|(?<=(?:${AT}) )${unnamed(TIME_BODY)})|(?:οχι|ποτε|never|not) ${A_TIME}`,
    ),
  ),
  /** A day that is over. It counts when the sentence names no other day. */
  gone: pattern(word("χθεσ|εχθεσ|προχθεσ|(?:the day before )?yesterday|last night")),
  /** The hours of another place: "Tokyo time", "ώρα Τόκιο", "UTC". Whether it is a place is looked at after that. */
  zone: pattern(
    behind(
      "(?:η )?ωρα (?<named>\\p{L}{3,})|(?<place>\\p{L}+(?: \\p{L}+){0,2}?) time|(?<short>utc|gmt|cet|cest|eet|eest|est|edt|cst|cdt|mst|mdt|pst|pdt|bst|ist|jst|kst|aest)",
    ),
  ),
  /** "For two weeks", "until I am back". */
  lasting: pattern(
    behind(
      `(?:για|for)(?: (?:τισ|the))?(?: (?:επομενεσ|next))? (?:${NUMBER}) (?:μερεσ|ημερεσ|εβδομαδεσ|μηνεσ|χρονια|days|weeks|months|years)|(?:μεχρι|εωσ|ωσ|until|till)(?: [\\p{L}\\p{N}]+){1,3}`,
    ),
  ),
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
      `(?:μεχρι|εωσ|ωσ|until|till)(?: (?:την|τη|τισ|το|τον|on|the))* (?:${ANY_DAY_WORD}|(?:${MONTH}) [0-9]{1,2}|[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}/[0-9]{1,2})`,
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
export type PatternName = keyof typeof PATTERNS;
