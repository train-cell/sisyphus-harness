import { describe, expect, it } from "vitest";
import { PhraseError } from "../../src/propose/errors.ts";
import { readSchedule, readWhen } from "../../src/propose/read.ts";
import { scheduleText } from "../../src/propose/schedule-text.ts";
import { Zone } from "../../src/schedule/zone.ts";

/** Wednesday, 10:00 in Athens. */
const now = Date.parse("2026-12-23T08:00:00Z");
const zone = new Zone("Europe/Athens");

const read = (text: string) => readSchedule(text, { now, zone });
/** The schedule in short: the expression, or the moment. */
const short = (text: string): string => {
  const { trigger } = read(text);
  if (trigger.kind === "cron_expression") return trigger.expression;
  return trigger.kind === "once" ? trigger.at_utc : trigger.event;
};
const reasonOf = (text: string): string => {
  try {
    return `read as ${short(text)}`;
  } catch (error) {
    if (error instanceof PhraseError) return error.reason;
    throw error;
  }
};

describe("a repeated schedule in words", () => {
  it.each([
    ["κάθε Δευτέρα στις 9", "0 9 * * 1"],
    ["Κάθε ΔΕΥΤΕΡΑ στις 9:15", "15 9 * * 1"],
    ["καθε δευτερα και πεμπτη στις 9 το βραδυ", "0 21 * * 1,4"],
    ["κάθε Δευτέρα, Τετάρτη και Παρασκευή στις 18:30", "30 18 * * 1,3,5"],
    ["Δευτέρα με Παρασκευή στις 8 και μισή", "30 8 * * 1-5"],
    ["από Δευτέρα έως Πέμπτη στις 7 παρά τέταρτο", "45 6 * * 1-4"],
    ["από Παρασκευή μέχρι Κυριακή στις 10", "0 10 * * 5-7"],
    ["από Σάββατο ως Δευτέρα στις 10", "0 10 * * 0,1,6"],
    ["τις Κυριακές στις 12 το μεσημέρι", "0 12 * * 0"],
    ["κάθε μέρα στις 8 π.μ.", "0 8 * * *"],
    ["καθημερινά στις 8 μ.μ.", "0 20 * * *"],
    ["τις καθημερινές στις 8", "0 8 * * 1-5"],
    ["κάθε εργάσιμη μέρα στις 8", "0 8 * * 1-5"],
    ["κάθε Σαββατοκύριακο στις 11", "0 11 * * 0,6"],
    ["κάθε βράδυ στις 10", "0 22 * * *"],
    ["κάθε πρωί στις 7:30", "30 7 * * *"],
    ["κάθε μεσημέρι", "0 12 * * *"],
    ["κάθε μέρα στις 5 το απόγευμα", "0 17 * * *"],
    ["κάθε μέρα στη μία το μεσημέρι", "0 13 * * *"],
    ["κάθε μέρα στις 12 το βράδυ", "0 0 * * *"],
    ["κάθε μέρα τα μεσάνυχτα", "0 0 * * *"],
    ["κάθε μέρα στις 9 και στις 17", "0 9,17 * * *"],
    ["κάθε μέρα στις 9 και 20", "20 9 * * *"],
    ["κάθε ώρα", "0 * * * *"],
    ["κάθε 15 λεπτά", "*/15 * * * *"],
    ["κάθε μισή ώρα", "*/30 * * * *"],
    ["κάθε τέταρτο", "*/15 * * * *"],
    ["κάθε δύο ώρες", "0 */2 * * *"],
    ["κάθε ώρα από τις 9 μέχρι τις 17", "0 9-17 * * *"],
    ["κάθε 2 ώρες από τις 9 το πρωί ως τις 5 το απόγευμα τις καθημερινές", "0 9-17/2 * * 1-5"],
    ["κάθε 15 λεπτά από τις 9 μέχρι τις 17", "*/15 9-16 * * *"],
    ["την 1η κάθε μήνα στις 9", "0 9 1 * *"],
    ["κάθε πρώτη του μήνα στις 9", "0 9 1 * *"],
    ["κάθε μήνα στις 5 στις 9", "0 9 5 * *"],
    ["στις 15 κάθε μήνα στις 10:30", "30 10 15 * *"],
    ["κάθε 25 Μαρτίου στις 9", "0 9 25 3 *"],
    ["στις 14 Φεβρουαρίου κάθε χρόνο στις 9", "0 9 14 2 *"],
  ])("in Greek: %s", (text, schedule) => {
    expect(short(text)).toBe(schedule);
  });

  it.each([
    ["every weekday at 8", "0 8 * * 1-5"],
    ["on weekdays at 8am", "0 8 * * 1-5"],
    ["Every Monday at 9:15", "15 9 * * 1"],
    ["Mondays and Thursdays at 9 pm", "0 21 * * 1,4"],
    ["every mon, wed and fri at 6:30 a.m.", "30 6 * * 1,3,5"],
    ["Monday to Friday at half past 8", "30 8 * * 1-5"],
    ["every Tuesday at quarter to 9", "45 8 * * 2"],
    ["every weekend at 10", "0 10 * * 0,6"],
    ["every sat and sun at 10", "0 10 * * 0,6"],
    ["daily at 08:30", "30 8 * * *"],
    ["every day at noon", "0 12 * * *"],
    ["every night at midnight", "0 0 * * *"],
    ["every night at 11", "0 23 * * *"],
    ["every evening at 8", "0 20 * * *"],
    ["every day at 5 in the afternoon", "0 17 * * *"],
    ["every day at 12 am", "0 0 * * *"],
    ["every hour", "0 * * * *"],
    ["hourly", "0 * * * *"],
    ["every 10 minutes", "*/10 * * * *"],
    ["every half hour", "*/30 * * * *"],
    ["every six hours", "0 */6 * * *"],
    ["every hour from 9 to 17 on weekdays", "0 9-17 * * 1-5"],
    ["every 30 minutes between 9 am and 5 pm", "*/30 9-16 * * *"],
    ["on the 1st of every month at 9", "0 9 1 * *"],
    ["every month on the 31st at 9", "0 9 31 * *"],
    ["monthly on the 5th at 9", "0 9 5 * *"],
    ["every year on March 25 at 9", "0 9 25 3 *"],
    ["every 25 December at 9", "0 9 25 12 *"],
  ])("in English: %s", (text, schedule) => {
    expect(short(text)).toBe(schedule);
  });
});

describe("one moment in words", () => {
  it.each([
    ["σε 20 λεπτά", "2026-12-23T08:20:00.000Z"],
    ["σε μισή ώρα", "2026-12-23T08:30:00.000Z"],
    ["σε μία ώρα και 15 λεπτά", "2026-12-23T09:15:00.000Z"],
    ["σε μιάμιση ώρα", "2026-12-23T09:30:00.000Z"],
    ["σε 3 μέρες στις 9", "2026-12-26T07:00:00.000Z"],
    ["σε 2 μέρες", "2026-12-25T08:00:00.000Z"],
    ["σήμερα στις 5 το απόγευμα", "2026-12-23T15:00:00.000Z"],
    ["απόψε στις 10", "2026-12-23T20:00:00.000Z"],
    ["αύριο στις 9", "2026-12-24T07:00:00.000Z"],
    ["αύριο το πρωί στις 7 και τέταρτο", "2026-12-24T05:15:00.000Z"],
    ["μεθαύριο το μεσημέρι", "2026-12-25T10:00:00.000Z"],
    ["την Παρασκευή στις 5 το απόγευμα", "2026-12-25T15:00:00.000Z"],
    ["την Τετάρτη στις 11", "2026-12-23T09:00:00.000Z"],
    ["την Τετάρτη στις 9", "2026-12-30T07:00:00.000Z"],
    ["την επόμενη Τετάρτη στις 11", "2026-12-30T09:00:00.000Z"],
    ["στις 25 Δεκεμβρίου στις 9", "2026-12-25T07:00:00.000Z"],
    ["στις 3 Ιανουαρίου στις 9", "2027-01-03T07:00:00.000Z"],
    ["στις 5/1 στις 9", "2027-01-05T07:00:00.000Z"],
    ["την 1η Μαΐου 2027 στις 9", "2027-05-01T06:00:00.000Z"],
    ["στις 17:30", "2026-12-23T15:30:00.000Z"],
    ["στις 9", "2026-12-24T07:00:00.000Z"],
    ["in 20 minutes", "2026-12-23T08:20:00.000Z"],
    ["in half an hour", "2026-12-23T08:30:00.000Z"],
    ["in an hour and a half", "2026-12-23T09:30:00.000Z"],
    ["in 2 weeks at 9", "2027-01-06T07:00:00.000Z"],
    ["today at 6 pm", "2026-12-23T16:00:00.000Z"],
    ["tonight at 10", "2026-12-23T20:00:00.000Z"],
    ["tomorrow morning at 9", "2026-12-24T07:00:00.000Z"],
    ["the day after tomorrow at 9", "2026-12-25T07:00:00.000Z"],
    ["on Monday at 9", "2026-12-28T07:00:00.000Z"],
    ["next Wednesday at 11", "2026-12-30T09:00:00.000Z"],
    ["on 2026-12-25 at 09:00", "2026-12-25T07:00:00.000Z"],
    ["on December 25th at 9", "2026-12-25T07:00:00.000Z"],
    ["on 25/12 at 9", "2026-12-25T07:00:00.000Z"],
  ])("%s", (text, moment) => {
    expect(short(text)).toBe(moment);
  });

  it("follows the clock on the wall over a change of clocks", () => {
    const evening = { now: Date.parse("2026-03-28T20:00:00Z"), zone };
    const at = (text: string) => readSchedule(text, evening).trigger;
    expect(at("αύριο στις 9")).toEqual({ kind: "once", at_utc: "2026-03-29T06:00:00.000Z" });
    // In real time, not by the clock on the wall.
    expect(at("σε 12 ώρες")).toEqual({ kind: "once", at_utc: "2026-03-29T08:00:00.000Z" });
    expect(at("in 1 day")).toEqual({ kind: "once", at_utc: "2026-03-29T19:00:00.000Z" });
  });
});

describe("the task in the same sentence", () => {
  it.each([
    ["Θύμισέ μου κάθε Δευτέρα στις 9 να πάρω τα χάπια", "Θύμισέ μου να πάρω τα χάπια"],
    ["κάθε μέρα στις 8: γράψε μια περίληψη", "γράψε μια περίληψη"],
    ["Every weekday at 8, run the tests", "run the tests"],
    ["Remind me in 20 minutes to drink water", "Remind me to drink water"],
    ["κάθε Δευτέρα στις 9 στείλε την καθημερινή αναφορά", "στείλε την καθημερινή αναφορά"],
    ["every Monday at 9 send the daily report", "send the daily report"],
    ["send the monthly report every Monday at 9", "send the monthly report"],
    ["κάθε μέρα στις 9 έλεγξε 3 αρχεία", "έλεγξε 3 αρχεία"],
    ["κάθε μέρα στις 9", ""],
  ])("%s", (text, rest) => {
    expect(read(text).rest).toBe(rest);
  });

  it("with another day in it gives a note, because the day could belong to the schedule", () => {
    const { trigger, notes } = read("κάθε Δευτέρα στις 9 γράψε το πλάνο για την Παρασκευή");
    expect(trigger).toEqual({ kind: "cron_expression", expression: "0 9 * * 1" });
    expect(notes).toEqual([{ kind: "unread", text: "την Παρασκευή" }]);
    expect(read("every day at 9 plan the work of tomorrow").notes).toEqual([
      { kind: "unread", text: "tomorrow" },
    ]);
  });
});

describe("a guess", () => {
  it("is said with the proposal", () => {
    expect(read("κάθε Δευτέρα").notes).toEqual([{ kind: "time_assumed", time: "09:00" }]);
    expect(short("κάθε Δευτέρα")).toBe("0 9 * * 1");
    expect(read("every evening").notes).toEqual([{ kind: "time_assumed", time: "20:00" }]);
    expect(read("κάθε μέρα στις 5").notes).toEqual([{ kind: "hour_unclear", time: "05:00" }]);
    expect(read("κάθε μέρα στις 05:00").notes).toEqual([]);
    expect(read("every day at 5 am").notes).toEqual([]);
    expect(read("κάθε μήνα στις 31 στις 9").notes).toEqual([{ kind: "short_months", day: 31 }]);
    expect(read("κάθε 29 Φεβρουαρίου στις 9").notes).toEqual([{ kind: "leap_day" }]);
    expect(read("κάθε μέρα στις 9").notes).toEqual([]);
  });
});

describe("a schedule that cannot be kept as it was said", () => {
  it.each([
    ["γράψε μια αναφορά", "no_time"],
    ["", "no_time"],
    ["sometimes", "no_time"],
    ["κάθε 45 λεπτά", "uneven"],
    ["every 5 hours", "uneven"],
    ["every 0 minutes", "uneven"],
    ["κάθε δεύτερη Δευτέρα στις 9", "every_other"],
    ["κάθε 2 μέρες στις 9", "every_other"],
    ["every other day at 9", "every_other"],
    ["every 2 weeks at 9", "every_other"],
    ["μέρα παρά μέρα στις 9", "every_other"],
    ["την πρώτη Δευτέρα του μήνα στις 9", "nth_weekday"],
    ["every first Monday of the month at 9", "nth_weekday"],
    ["την τελευταία μέρα του μήνα στις 9", "last_day"],
    ["on the last day of every month at 9", "last_day"],
    ["κάθε μέρα εκτός από την Κυριακή στις 9", "exception"],
    ["every day except weekends at 9", "exception"],
    ["κάθε μέρα στις 9 μέχρι τις 5 Ιανουαρίου", "until"],
    ["every day at 9 until Friday", "until"],
    ["κάθε εβδομάδα στις 9", "week_day"],
    ["weekly at 9", "week_day"],
    ["κάθε μήνα στις 9", "month_day"],
    ["every month at 9:30", "month_day"],
    ["το Σαββατοκύριακο στις 9", "which_day"],
    ["κάθε μέρα στις 9:15 και στις 17:00", "two_times"],
    ["κάθε Δευτέρα στις 9 και κάθε Πέμπτη στις 17", "two_schedules"],
    ["every Monday at 9 and tomorrow at 10", "two_schedules"],
    ["κάθε Δευτέρα στις 9 γράψε το σχέδιο και στις 5 το απόγευμα τύπωσέ το", "two_schedules"],
    ["write the plan for Friday every day at 9", "two_schedules"],
    ["μέχρι τις 5 Ιανουαρίου στις 9 κάθε μέρα", "until"],
    ["Δευτέρα έως Παρασκευή στις 9 μέχρι την Κυριακή", "until"],
    ["the monthly report", "month_day"],
    ["κάθε μέρα στις 25", "time"],
    ["κάθε μέρα στις 9:75", "time"],
    ["every day at 24:00", "time"],
    ["at 15 am", "time"],
    ["στις 30 Φεβρουαρίου στις 9", "date"],
    ["on 2026-13-01 at 9", "date"],
    ["on 3/4 at 9", "date_order"],
    ["σήμερα στις 9", "past"],
    ["on 2025-01-01 at 9", "past"],
    ["κάθε ώρα από τις 17 μέχρι τις 9", "window"],
    ["κάθε ώρα από τις 9:30 μέρι τις 17", "two_schedules"],
    ["every hour from 9:30 to 17", "window"],
  ])("%s", (text, reason) => {
    expect(reasonOf(text)).toBe(reason);
  });

  it("is explained in the language of the person, with a way on", () => {
    const explain = (text: string): string => {
      try {
        read(text);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    expect(explain("κάθε 45 λεπτά")).toBe(
      "«κάθε 45 λεπτά» δεν μοιράζεται ακριβώς μέσα σε μία ώρα. Διάλεξε 30 ή 60 λεπτά.",
    );
    expect(explain("every 5 hours")).toBe(
      '"every 5 hours" does not divide a day evenly. Choose 4 or 6 hours.',
    );
    expect(explain("σήμερα στις 9")).toContain("έχει περάσει");
    expect(explain("write a report")).toContain("every Monday at 9");
  });

  it("does not take long for a long text", () => {
    const long = `${"κάθε και στις 9 παρά ".repeat(900)}τέλος`;
    const start = performance.now();
    reasonOf(long);
    expect(performance.now() - start).toBeLessThan(500);
    expect(reasonOf("α".repeat(20_001))).toBe("too_long");
  });
});

/** A word that changes the meaning is never dropped in silence. */
describe("words that change when something happens", () => {
  it.each([
    ["χθες στις 8", "past"],
    ["yesterday at 8", "past"],
    ["θύμισέ μου χθες στις 8 να πάρω τη Μαρία", "past"],
    ["κάθε μέρα στις 9 ως τις 15 Ιανουαρίου", "until"],
    ["κάθε μέρα ως την Παρασκευή στις 9", "until"],
    ["every day at 9 for two weeks", "until"],
    ["κάθε μέρα στις 9 για 3 μέρες", "until"],
    ["every day at 9 until I am back", "until"],
    ["αύριο ή μεθαύριο στις 9", "either"],
    ["αύριο στις 9 ή μεθαύριο στις 10", "either"],
    ["remind me on Monday or Tuesday at 9 to call Maria", "either"],
    ["every day at 9 or 10", "either"],
    ["κάθε μέρα στις 9 ή στις 10", "either"],
    ["όχι κάθε μέρα στις 9", "negated"],
    ["never at 9", "negated"],
    ["ποτέ τη Δευτέρα στις 9", "negated"],
    ["not on Monday at 9", "negated"],
    ["every Monday at 9 Tokyo time", "zone"],
    ["remind me every Monday at 9 New York time to call Ken", "zone"],
    ["κάθε Δευτέρα στις 9 ώρα Τόκιο", "zone"],
    ["tomorrow at 9 UTC", "zone"],
  ])("are refused by their reason: %s", (text, reason) => {
    expect(reasonOf(text)).toBe(reason);
  });

  it.each([
    ["remind me tomorrow at 9 to answer the mail of yesterday", "to answer the mail of yesterday"],
    ["θύμισέ μου αύριο στις 9 να μην ξεχάσω τα χάπια", "να μην ξεχάσω τα χάπια"],
    ["θύμισέ μου αύριο στις 9 να ρωτήσω πότε ανοίγει", "να ρωτήσω πότε ανοίγει"],
    // Only its accent tells "when" from "never".
    [
      "θύμισέ μου αύριο στις 9 να ρωτήσω πότε τη Δευτέρα ανοίγει",
      "να ρωτήσω πότε τη Δευτέρα ανοίγει",
    ],
    ["remind me every day at 9 it is coffee time", "it is coffee time"],
    ["θύμισέ μου κάθε βράδυ στις 9 ώρα για ύπνο", "ώρα για ύπνο"],
    ["remind me tomorrow at 9 to buy 2 or 3 apples", "to buy 2 or 3 apples"],
    ["αύριο στις 9 η Μαρία έχει γιορτή", "η Μαρία έχει γιορτή"],
    ["remind me at 11 to book a room for two weeks", "to book a room for two weeks"],
  ])("stay in the task when they belong to it: %s", (text, task) => {
    expect(read(text).rest).toContain(task);
  });
});

describe("a text that says only when", () => {
  const when = (text: string) => readWhen(text, { now, zone });

  it.each([
    ["κάθε μέρα στις 9 εκτός αργιών", "«εκτός αργιών»"],
    ["every day at 9 when it rains", '"when it rains"'],
    ["every second day at 9 maybe", "every second day"],
    ["last Monday at 9", '"last"'],
    ["κάθε Δευτέρα στις 9 εναλλάξ", "«εναλλάξ»"],
    [`every day at 9 ${"x".repeat(300)}`, `"${"x".repeat(100)}…"`],
  ])("names what nobody understands: %s", (text, words) => {
    expect(() => when(text)).toThrow(PhraseError);
    expect(() => when(text)).toThrow(words);
  });

  it.each([
    "κάθε Δευτέρα στις 9 ακριβώς",
    "Θύμισέ μου κάθε Δευτέρα στις 9 η ώρα, παρακαλώ",
    "every Monday at about 9",
    "please, every Monday at 9 sharp, local time",
  ])("may have small words that change nothing: %s", (text) => {
    expect(when(text).trigger).toEqual({ kind: "cron_expression", expression: "0 9 * * 1" });
  });
});

describe("a text that is no time", () => {
  const when = (text: string) => readWhen(text, { now, zone }).trigger;

  it.each([
    'when "calendar_changed" happens',
    "when calendar_changed happens",
    "When calendar_changed happens.",
    "on calendar_changed",
    "every time calendar_changed comes",
    "όταν συμβεί «calendar_changed»",
    "Όταν συμβεί calendar_changed",
    "όταν έρθει το calendar_changed",
    "κάθε φορά που συμβαίνει το γεγονός calendar_changed",
  ])("is an event: %s", (text) => {
    expect(when(text)).toEqual({ kind: "event", event: "calendar_changed" });
  });

  it("takes back what it says about an event itself, in both languages", () => {
    const trigger = { kind: "event", event: "deploy" } as const;
    for (const language of ["el", "en"] as const)
      expect(when(scheduleText(trigger, zone, language))).toEqual(trigger);
  });

  it.each([
    ["when Calendar_changed happens", "small letters"],
    ["όταν συμβεί «calendar-changed»", "μικρά λατινικά γράμματα"],
    [`when "${"x".repeat(65)}" happens`, "small letters"],
  ])("says how an event is written: %s", (text, words) => {
    expect(() => when(text)).toThrow(PhraseError);
    expect(() => when(text)).toThrow(words);
  });

  it.each(["when it rains", "after lunch", "όταν βρέχει", "when deploy happens at 9"])(
    "takes no other words for an event: %s",
    (text) => {
      expect(() => when(text)).toThrow(PhraseError);
    },
  );

  // A person who writes so means a time, or nothing that anybody could send. A job of it would never run.
  it.each([
    ...["when monday comes", "When Friday arrives", "whenever tomorrow comes", "on event monday"],
    ...[
      "when noon comes",
      "when the weekend comes",
      "when the evening comes",
      "when january comes",
    ],
    ...["each time it happens", "every time something happens", "when nothing happens"],
    ...["after the event tomorrow", "όταν έρθει monday", "when 9 comes", "when summer comes"],
    ...[
      "when sunset comes",
      "when christmas comes",
      "whenever somebody arrives",
      "when time comes",
    ],
  ])("makes no event that nobody sends: %s", (text) => {
    expect(() => when(text)).toThrow(PhraseError);
  });

  it.each([
    ['when "monday" happens', "monday"],
    ['on "deploy"', "deploy"],
    ["when deploy happens", "deploy"],
    ["on event mail", "mail"],
    ["when monday_report arrives", "monday_report"],
  ])("is an event when its name says so: %s", (text, event) => {
    expect(when(text)).toEqual({ kind: "event", event });
  });

  it("leaves a day to whoever reads days", () => {
    expect(when("on Monday")).toMatchObject({ kind: "once" });
  });

  it.each([
    ["0 9 * * 1-5", "0 9 * * 1-5"],
    ["  */15  8-18 * * mon-fri ", "*/15 8-18 * * 1-5"],
  ])("is five fields of cron: %s", (text, expression) => {
    expect(when(text)).toEqual({ kind: "cron_expression", expression });
  });

  it("names the field that is wrong", () => {
    expect(() => when("0 25 * * *")).toThrow("hour");
  });
});
