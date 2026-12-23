import { describe, expect, it } from "vitest";
import { readSchedule } from "../../src/propose/read.ts";
import { scheduleText } from "../../src/propose/schedule-text.ts";
import { Zone } from "../../src/schedule/zone.ts";

const zone = new Zone("Europe/Athens");
const cron = (expression: string) => ({ kind: "cron_expression", expression }) as const;

describe("a schedule as a person reads it", () => {
  it.each([
    ["0 9 * * *", "κάθε μέρα στις 09:00", "every day at 09:00"],
    ["0 9,17 * * *", "κάθε μέρα στις 09:00 και 17:00", "every day at 09:00 and 17:00"],
    ["15 9 * * 1", "κάθε Δευτέρα στις 09:15", "every Monday at 09:15"],
    ["0 9 * * 1,4", "κάθε Δευτέρα και Πέμπτη στις 09:00", "every Monday and Thursday at 09:00"],
    ["30 8 * * 1-5", "Δευτέρα έως Παρασκευή στις 08:30", "Monday to Friday at 08:30"],
    ["0 10 * * 5-7", "Παρασκευή έως Κυριακή στις 10:00", "Friday to Sunday at 10:00"],
    ["0 11 * * 0,6", "κάθε Σάββατο και Κυριακή στις 11:00", "every Saturday and Sunday at 11:00"],
    ["0 9 5 * *", "κάθε μήνα στις 5 του μήνα, ώρα 09:00", "every month on day 5 at 09:00"],
    ["0 9 25 3 *", "κάθε χρόνο, 25 Μαρτίου στις 09:00", "every year on 25 March at 09:00"],
    ["* * * * *", "κάθε λεπτό", "every minute"],
    ["*/15 * * * *", "κάθε 15 λεπτά", "every 15 minutes"],
    ["*/15 9-16 * * *", "κάθε 15 λεπτά, 09:00 έως 16:45", "every 15 minutes, 09:00 to 16:45"],
    ["0 * * * *", "κάθε ώρα", "every hour"],
    ["20 * * * *", "κάθε ώρα, 20 λεπτά μετά", "every hour, 20 minutes past"],
    ["0 */2 * * *", "κάθε 2 ώρες", "every 2 hours"],
    [
      "0 9-17/2 * * 1-5",
      "κάθε 2 ώρες, 09:00 έως 17:00, Δευτέρα έως Παρασκευή",
      "every 2 hours, 09:00 to 17:00, Monday to Friday",
    ],
    ["0 9 1-7 * 1", "με το πρόγραμμα 0 9 1-7 * 1", "on the schedule 0 9 1-7 * 1"],
    ["5,20 9 * * *", "κάθε μέρα στις 09:05 και 09:20", "every day at 09:05 and 09:20"],
    ["1-50/7 3,5 * 6 *", "με το πρόγραμμα 1-50/7 3,5 * 6 *", "on the schedule 1-50/7 3,5 * 6 *"],
  ])("%s", (expression, greek, english) => {
    expect(scheduleText(cron(expression), zone, "el")).toBe(greek);
    expect(scheduleText(cron(expression), zone, "en")).toBe(english);
  });

  it("names the day of a timer, and the event", () => {
    const timer = { kind: "once", at_utc: "2026-12-25T07:00:00.000Z" } as const;
    expect(scheduleText(timer, zone, "el")).toBe(
      "μία φορά, Παρασκευή 25 Δεκεμβρίου 2026 στις 09:00",
    );
    expect(scheduleText(timer, zone, "en")).toBe("once, Friday 25 December 2026 at 09:00");
    const event = { kind: "event", event: "project_opened" } as const;
    expect(scheduleText(event, zone, "el")).toBe("όταν συμβεί «project_opened»");
    expect(scheduleText(event, zone, "en")).toBe('when "project_opened" happens');
  });

  it("can be read again, and means the same", () => {
    const now = Date.parse("2026-12-23T08:00:00Z");
    const all = ["0 9 * * *", "0 9,17 * * *", "0 9 * * 1,4", "30 8 * * 1-5", "0 10 * * 5-7"];
    all.push("*/15 * * * *", "0 * * * *", "0 */2 * * *", "0 9 25 3 *", "0 11 * * 0,6");
    for (const expression of all) {
      for (const language of ["el", "en"] as const) {
        const text = scheduleText(cron(expression), zone, language);
        expect([text, readSchedule(text, { now, zone }).trigger]).toEqual([text, cron(expression)]);
      }
    }
  });
});
