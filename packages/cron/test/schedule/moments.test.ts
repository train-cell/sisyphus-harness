import { describe, expect, it } from "vitest";
import { matches, momentsAfter, nextMoment } from "../../src/schedule/moments.ts";
import { Zone } from "../../src/schedule/zone.ts";

/** The next `count` moments after `from` in short UTC form. */
function moments(expression: string, zone: string, from: string, count: number): string[] {
  const trigger = { kind: "cron_expression", expression } as const;
  const found: string[] = [];
  for (const moment of momentsAfter(trigger, new Zone(zone), Date.parse(from))) {
    found.push(new Date(moment).toISOString().replace(":00.000Z", "Z"));
    if (found.length === count) break;
  }
  return found;
}

const ATHENS = "Europe/Athens";
const HOWE = "Australia/Lord_Howe";

describe("the moments of a schedule", () => {
  it("are in the time zone of the job", () => {
    expect(moments("0 9 * * *", ATHENS, "2026-01-10T00:00:00Z", 1)).toEqual(["2026-01-10T07:00Z"]);
    expect(moments("0 9 * * *", ATHENS, "2026-07-10T00:00:00Z", 1)).toEqual(["2026-07-10T06:00Z"]);
    expect(moments("0 9 * * *", "Asia/Kathmandu", "2026-07-10T00:00:00Z", 1)).toEqual([
      "2026-07-10T03:15Z",
    ]);
    expect(moments("0 9 * * *", "UTC", "2026-07-10T00:00:00Z", 1)).toEqual(["2026-07-10T09:00Z"]);
  });

  it("come after the given moment, never at it", () => {
    expect(moments("0 9 * * *", "UTC", "2026-07-10T09:00:00Z", 1)).toEqual(["2026-07-11T09:00Z"]);
    expect(moments("0 9 * * *", "UTC", "2026-07-10T08:59:59.999Z", 1)).toEqual([
      "2026-07-10T09:00Z",
    ]);
    expect(moments("0 9 * * *", "UTC", "2026-07-10T09:00:00.001Z", 1)).toEqual([
      "2026-07-11T09:00Z",
    ]);
  });

  it("join the day of the month and the weekday with OR when both are limited, as cron does", () => {
    expect(moments("0 0 13 * 5", "UTC", "2026-03-07T00:00:00Z", 4)).toEqual([
      "2026-03-13T00:00Z",
      "2026-03-20T00:00Z",
      "2026-03-27T00:00Z",
      "2026-04-03T00:00Z",
    ]);
    expect(moments("0 0 */2 * 1", "UTC", "2026-03-01T00:00:00Z", 2)).toEqual([
      "2026-03-09T00:00Z",
      "2026-03-23T00:00Z",
    ]);
  });
});

describe("the calendar", () => {
  it("runs on 29 February in leap years only, over 2100 too", () => {
    expect(moments("0 0 29 2 *", "UTC", "2026-01-01T00:00:00Z", 2)).toEqual([
      "2028-02-29T00:00Z",
      "2032-02-29T00:00Z",
    ]);
    expect(moments("0 0 29 2 *", "UTC", "2096-03-01T00:00:00Z", 1)).toEqual(["2104-02-29T00:00Z"]);
  });

  it("leaves short months out for the 31st", () => {
    expect(moments("0 9 31 * *", "UTC", "2026-01-31T12:00:00Z", 4)).toEqual([
      "2026-03-31T09:00Z",
      "2026-05-31T09:00Z",
      "2026-07-31T09:00Z",
      "2026-08-31T09:00Z",
    ]);
  });

  it("goes over the end of a year", () => {
    expect(moments("0 0 1 1 *", ATHENS, "2026-06-01T00:00:00Z", 2)).toEqual([
      "2026-12-31T22:00Z",
      "2027-12-31T22:00Z",
    ]);
  });
});

describe("spring, when the clock goes forward", () => {
  // Athens, 29 March 2026: 03:00 becomes 04:00, at 01:00 UTC.
  it("runs a time that does not exist once, at the next valid moment", () => {
    expect(moments("30 3 * * *", ATHENS, "2026-03-28T00:00:00Z", 3)).toEqual([
      "2026-03-28T01:30Z",
      "2026-03-29T01:00Z",
      "2026-03-30T00:30Z",
    ]);
  });

  it("makes one run of several times that do not exist", () => {
    expect(moments("*/20 3 * * *", ATHENS, "2026-03-28T22:00:00Z", 2)).toEqual([
      "2026-03-29T01:00Z",
      "2026-03-30T00:00Z",
    ]);
    expect(moments("0 3,4 * * *", ATHENS, "2026-03-28T22:00:00Z", 2)).toEqual([
      "2026-03-29T01:00Z",
      "2026-03-30T00:00Z",
    ]);
  });

  it("follows real time for a job of every hour", () => {
    expect(moments("*/30 * * * *", ATHENS, "2026-03-29T00:00:00Z", 4)).toEqual([
      "2026-03-29T00:30Z",
      "2026-03-29T01:00Z",
      "2026-03-29T01:30Z",
      "2026-03-29T02:00Z",
    ]);
    expect(moments("30 * * * *", ATHENS, "2026-03-29T00:00:00Z", 2)).toEqual([
      "2026-03-29T00:30Z",
      "2026-03-29T01:30Z",
    ]);
  });

  it("knows a change of half an hour", () => {
    // Lord Howe, 4 October 2026: 02:00 becomes 02:30, at 15:30 UTC of the day before.
    expect(moments("15 2 * * *", HOWE, "2026-10-02T20:00:00Z", 2)).toEqual([
      "2026-10-03T15:30Z",
      "2026-10-04T15:15Z",
    ]);
  });

  it("knows a change at midnight", () => {
    // Cairo, 24 April 2026: 00:00 becomes 01:00, at 22:00 UTC of the day before.
    expect(moments("0 0 * * *", "Africa/Cairo", "2026-04-22T23:00:00Z", 2)).toEqual([
      "2026-04-23T22:00Z",
      "2026-04-24T21:00Z",
    ]);
  });

  it("runs once for a whole day that a zone left out", () => {
    // Samoa went over the date line: after 29 December 2011 came 31 December.
    expect(moments("0 9 * * *", "Pacific/Apia", "2011-12-29T12:00:00Z", 3)).toEqual([
      "2011-12-29T19:00Z",
      "2011-12-30T10:00Z",
      "2011-12-30T19:00Z",
    ]);
  });
});

describe("autumn, when the clock goes back", () => {
  // Athens, 25 October 2026: 04:00 becomes 03:00, at 01:00 UTC.
  it("runs a time that exists twice once, the first time", () => {
    expect(moments("30 3 * * *", ATHENS, "2026-10-24T12:00:00Z", 2)).toEqual([
      "2026-10-25T00:30Z",
      "2026-10-26T01:30Z",
    ]);
    expect(moments("*/30 3 * * *", ATHENS, "2026-10-24T12:00:00Z", 3)).toEqual([
      "2026-10-25T00:00Z",
      "2026-10-25T00:30Z",
      "2026-10-26T01:00Z",
    ]);
  });

  it("does not run again when it is asked between the two", () => {
    expect(moments("30 3 * * *", ATHENS, "2026-10-25T01:10:00Z", 1)).toEqual(["2026-10-26T01:30Z"]);
    expect(moments("*/30 3-4 * * *", ATHENS, "2026-10-25T01:10:00Z", 1)).toEqual([
      "2026-10-25T02:00Z",
    ]);
  });

  it("follows real time for a job of every hour", () => {
    expect(moments("0 * * * *", ATHENS, "2026-10-24T23:30:00Z", 4)).toEqual([
      "2026-10-25T00:00Z",
      "2026-10-25T01:00Z",
      "2026-10-25T02:00Z",
      "2026-10-25T03:00Z",
    ]);
  });

  it("knows a change of half an hour", () => {
    // Lord Howe, 5 April 2026: 02:00 becomes 01:30, at 15:00 UTC of the day before.
    expect(moments("45 1 * * *", HOWE, "2026-04-03T20:00:00Z", 2)).toEqual([
      "2026-04-04T14:45Z",
      "2026-04-05T15:15Z",
    ]);
  });
});

describe("a year", () => {
  it.each([ATHENS, HOWE, "America/St_Johns", "UTC"])(
    "has one run a day in %s, and each in its own day",
    (name) => {
      const zone = new Zone(name);
      for (const expression of ["30 3 * * *", "0 0 * * *", "45 1 * * *", "15 2 * * *"]) {
        const days = new Set<string>();
        let count = 0;
        const trigger = { kind: "cron_expression", expression } as const;
        const end = Date.parse("2027-01-01T00:00:00Z") - zone.offsetAt(Date.UTC(2027, 0, 1));
        const start = Date.parse("2026-01-01T00:00:00Z") - zone.offsetAt(Date.UTC(2026, 0, 1)) - 1;
        for (const moment of momentsAfter(trigger, zone, start)) {
          if (moment >= end) break;
          count += 1;
          days.add(new Date(moment + zone.offsetAt(moment)).toISOString().slice(0, 10));
        }
        expect([expression, count, days.size]).toEqual([expression, 365, 365]);
      }
    },
  );

  it("of a job of every minute is worked out in under three seconds", () => {
    const start = performance.now();
    let count = 0;
    const from = Date.parse("2026-01-01T00:00:00Z") - 1;
    const trigger = { kind: "cron_expression", expression: "* * * * *" } as const;
    let before = from;
    let widest = 0;
    for (const moment of momentsAfter(trigger, new Zone(ATHENS), from)) {
      if (moment >= Date.parse("2027-01-01T00:00:00Z")) break;
      if (count > 0) widest = Math.max(widest, moment - before);
      before = moment;
      count += 1;
    }
    expect([count, widest]).toEqual([365 * 24 * 60, 60_000]);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("other triggers", () => {
  const zone = new Zone(ATHENS);
  it("a timer has one moment", () => {
    const once = { kind: "once", at_utc: "2026-12-24T06:00:00Z" } as const;
    const at = Date.parse(once.at_utc);
    expect(nextMoment(once, zone, at - 1)).toBe(at);
    expect(nextMoment(once, zone, at)).toBeNull();
    expect(matches(once, zone, at)).toBe(true);
    expect(matches(once, zone, at + 1)).toBe(false);
  });

  it("an event has none of its own", () => {
    const event = { kind: "event", event: "project_opened" } as const;
    expect(nextMoment(event, zone, 0)).toBeNull();
    expect(matches(event, zone, 0)).toBe(false);
  });

  it("a moment belongs to a schedule or not", () => {
    const daily = { kind: "cron_expression", expression: "30 3 * * *" } as const;
    expect(matches(daily, zone, Date.parse("2026-10-25T00:30:00Z"))).toBe(true);
    expect(matches(daily, zone, Date.parse("2026-10-25T01:30:00Z"))).toBe(false);
    expect(matches(daily, zone, Date.parse("2026-03-29T01:00:00Z"))).toBe(true);
    expect(matches(daily, zone, Date.parse("2026-10-25T00:30:00.001Z"))).toBe(false);
  });
});

describe("a time zone", () => {
  it.each(["Mars/Base", "", "+03:00", "Europe/Athens\n", "../../etc"])("%j is refused", (name) => {
    expect(() => new Zone(name)).toThrow(expect.objectContaining({ code: "ERR_CRON_TIMEZONE" }));
  });

  it("is written in one form", () => {
    expect(new Zone("europe/athens").name).toBe(ATHENS);
  });
});
