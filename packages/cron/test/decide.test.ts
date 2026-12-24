import { describe, expect, it } from "vitest";
import { type Decision, decide, type PlannedJob } from "../src/decide.ts";
import type { Trigger } from "../src/schedule/moments.ts";
import { Zone } from "../src/schedule/zone.ts";

const cron = (expression: string): Trigger => ({ kind: "cron_expression", expression });
const NIGHT = { start_local: "23:00", end_local: "07:00" };

interface Case {
  trigger?: Trigger;
  zone?: string;
  quiet?: PlannedJob["quiet"];
  policy?: PlannedJob["policy"];
  planned: string;
  now: string;
  held?: string;
  awakeSince?: string;
  catchUp?: number;
}

const short = (utc: number | null): string | null =>
  utc === null ? null : new Date(utc).toISOString().replace(":00.000Z", "Z");

/** The decision in a form that is easy to read: "run 07:00 next 08:00 {…}". */
function decided(given: Case): string {
  const job: PlannedJob = {
    trigger: given.trigger ?? cron("0 * * * *"),
    zone: new Zone(given.zone ?? "UTC"),
    quiet: given.quiet ?? null,
    policy: given.policy ?? "run_once",
    planned: Date.parse(given.planned),
  };
  const decision: Decision = decide(job, {
    now: Date.parse(given.now),
    awakeSince: Date.parse(given.awakeSince ?? given.now),
    held: given.held === undefined ? null : Date.parse(given.held),
    catchUp: given.catchUp ?? 3,
  });
  if (decision.act === "wait") return `wait until ${short(decision.until)}`;
  const what = decision.act === "skip" ? decision.status : "run";
  const summary = Object.keys(decision.summary).length
    ? ` ${JSON.stringify(decision.summary)}`
    : "";
  return `${what} ${short(decision.moment)} next ${short(decision.next)}${summary}`;
}

const missed = (count: number, from: string, to: string, why: string) =>
  JSON.stringify({ missed: count, from: `${from}:00.000Z`, to: `${to}:00.000Z`, why });

describe("a moment on time", () => {
  it("runs, and the plan goes on", () => {
    expect(decided({ planned: "2026-12-23T10:00Z", now: "2026-12-23T10:00:01Z" })).toBe(
      "run 2026-12-23T10:00Z next 2026-12-23T11:00Z",
    );
    expect(decided({ planned: "2026-12-23T10:00Z", now: "2026-12-23T10:01:00Z" })).toBe(
      "run 2026-12-23T10:00Z next 2026-12-23T11:00Z",
    );
  });

  it("is late after a minute, and the row says so", () => {
    expect(decided({ planned: "2026-12-23T10:00Z", now: "2026-12-23T10:01:01Z" })).toBe(
      `run 2026-12-23T10:00Z next 2026-12-23T11:00Z ${missed(1, "2026-12-23T10:00", "2026-12-23T10:00", "off")}`,
    );
  });

  it("does not run early", () => {
    expect(decided({ planned: "2026-12-23T10:00Z", now: "2026-12-23T09:59:59.999Z" })).toBe(
      "wait until 2026-12-23T10:00Z",
    );
  });

  it("is not missed when it waited for room", () => {
    expect(
      decided({
        policy: "skip",
        planned: "2026-12-23T10:00Z",
        now: "2026-12-23T10:20Z",
        held: "2026-12-23T10:00Z",
      }),
    ).toBe("run 2026-12-23T10:00Z next 2026-12-23T11:00Z");
  });
});

describe("missed moments", () => {
  // The computer slept from half past two to half past ten.
  const slept = { planned: "2026-12-23T03:00Z", now: "2026-12-23T10:30Z" };

  it("are skipped with one row that says how many", () => {
    expect(decided({ ...slept, policy: "skip" })).toBe(
      `skipped_missed 2026-12-23T10:00Z next 2026-12-23T11:00Z ${missed(8, "2026-12-23T03:00", "2026-12-23T10:00", "off")}`,
    );
  });

  it("become one run that says how many", () => {
    expect(decided({ ...slept, policy: "run_once" })).toBe(
      `run 2026-12-23T10:00Z next 2026-12-23T11:00Z ${missed(8, "2026-12-23T03:00", "2026-12-23T10:00", "off")}`,
    );
  });

  it("run one after the other, up to a limit", () => {
    expect(decided({ ...slept, policy: "run_all" })).toBe(
      `skipped_missed 2026-12-23T07:00Z next 2026-12-23T08:00Z ${missed(5, "2026-12-23T03:00", "2026-12-23T07:00", "limit")}`,
    );
    const rest = { ...slept, policy: "run_all" } as const;
    expect(decided({ ...rest, planned: "2026-12-23T08:00Z" })).toBe(
      `run 2026-12-23T08:00Z next 2026-12-23T09:00Z ${missed(1, "2026-12-23T08:00", "2026-12-23T08:00", "off")}`,
    );
    expect(decided({ ...rest, planned: "2026-12-23T10:00Z" })).toBe(
      `run 2026-12-23T10:00Z next 2026-12-23T11:00Z ${missed(1, "2026-12-23T10:00", "2026-12-23T10:00", "off")}`,
    );
  });

  it("do not take the moment that comes right now with them", () => {
    const woke = { planned: "2026-12-23T08:00Z", now: "2026-12-23T10:00:20Z" };
    expect(decided({ ...woke, policy: "skip" })).toBe(
      `skipped_missed 2026-12-23T09:00Z next 2026-12-23T10:00Z ${missed(2, "2026-12-23T08:00", "2026-12-23T09:00", "off")}`,
    );
    expect(decided({ ...woke, policy: "run_once" })).toBe(
      `run 2026-12-23T10:00Z next 2026-12-23T11:00Z ${missed(2, "2026-12-23T08:00", "2026-12-23T09:00", "off")}`,
    );
  });

  it("say when the harness was there but busy", () => {
    expect(decided({ ...slept, policy: "skip", awakeSince: "2026-12-22T00:00Z" })).toContain(
      '"why":"busy"',
    );
  });

  it("of a clock set forward are missed moments like any other", () => {
    expect(
      decided({ policy: "skip", planned: "2026-12-23T03:00Z", now: "2027-12-23T02:30Z" }),
    ).toBe(
      `skipped_missed 2027-12-23T02:00Z next 2027-12-23T03:00Z ${missed(8760, "2026-12-23T03:00", "2027-12-23T02:00", "off")}`,
    );
  });
});

describe("quiet hours", () => {
  const quiet = { quiet: NIGHT };

  it("give one row for a whole night", () => {
    expect(decided({ ...quiet, planned: "2026-12-23T23:00Z", now: "2026-12-23T23:00:02Z" })).toBe(
      'skipped_quiet 2026-12-23T23:00Z next 2026-12-24T07:00Z {"quiet":8,"from":"2026-12-23T23:00:00.000Z","to":"2026-12-24T06:00:00.000Z"}',
    );
  });

  it("do not count as missed when the computer slept through them", () => {
    expect(
      decided({
        ...quiet,
        policy: "skip",
        planned: "2026-12-24T00:00Z",
        now: "2026-12-24T07:30Z",
        trigger: cron("0 0-6 * * *"),
      }),
    ).toBe(
      'skipped_quiet 2026-12-24T06:00Z next 2026-12-25T00:00Z {"quiet":7,"from":"2026-12-24T00:00:00.000Z","to":"2026-12-24T06:00:00.000Z"}',
    );
    expect(decided({ ...quiet, planned: "2026-12-23T22:00Z", now: "2026-12-24T07:30Z" })).toBe(
      'run 2026-12-24T07:00Z next 2026-12-24T08:00Z {"missed":2,"from":"2026-12-23T22:00:00.000Z","to":"2026-12-24T07:00:00.000Z","why":"off","quiet":8}',
    );
  });

  it("let nothing start that was missed before", () => {
    expect(decided({ ...quiet, planned: "2026-12-23T20:00Z", now: "2026-12-24T02:00:00Z" })).toBe(
      "wait until 2026-12-24T07:00Z",
    );
  });

  it("hold back a timer and an event, because nothing would come after them", () => {
    const once = { kind: "once", at_utc: "2026-12-23T23:30:00Z" } as const;
    const timer = {
      ...quiet,
      trigger: once,
      policy: "skip",
      planned: "2026-12-23T23:30Z",
    } as const;
    expect(decided({ ...timer, now: "2026-12-23T23:30:01Z" })).toBe("wait until 2026-12-24T07:00Z");
    expect(decided({ ...timer, now: "2026-12-24T07:00:03Z" })).toBe(
      "run 2026-12-23T23:30Z next null",
    );
    const event = { kind: "event", event: "project_opened" } as const;
    const seen = {
      ...quiet,
      trigger: event,
      policy: "skip",
      planned: "2026-12-23T23:30:10.123Z",
    } as const;
    expect(decided({ ...seen, now: "2026-12-23T23:30:11Z" })).toBe("wait until 2026-12-24T07:00Z");
    expect(decided({ ...seen, now: "2026-12-24T07:00:03Z" })).toBe(
      "run 2026-12-23T23:30:10.123Z next null",
    );
  });

  it("do not stop a person who asks for a run now", () => {
    expect(
      decided({ ...quiet, planned: "2026-12-24T01:12:13.456Z", now: "2026-12-24T01:12:14Z" }),
    ).toBe("run 2026-12-24T01:12:13.456Z next 2026-12-24T02:00Z");
  });
});

describe("what somebody asked for", () => {
  it("runs late too, and the missed moments are decided after it", () => {
    const asked = "2026-12-23T03:10:05.500Z";
    expect(decided({ policy: "skip", planned: asked, now: "2026-12-23T10:30Z" })).toBe(
      "run 2026-12-23T03:10:05.500Z next 2026-12-23T04:00Z",
    );
  });

  it("before a timer leaves the timer in place, and after it nothing comes", () => {
    const once = { kind: "once", at_utc: "2026-12-24T09:00:00Z" } as const;
    expect(
      decided({ trigger: once, planned: "2026-12-23T10:00:01.001Z", now: "2026-12-23T10:00:02Z" }),
    ).toBe("run 2026-12-23T10:00:01.001Z next 2026-12-24T09:00Z");
    expect(
      decided({ trigger: once, planned: "2026-12-25T10:00:01.001Z", now: "2026-12-25T10:00:02Z" }),
    ).toBe("run 2026-12-25T10:00:01.001Z next null");
  });
});

describe("a timer and an event that were missed", () => {
  const once = { kind: "once", at_utc: "2026-12-23T09:00:00Z" } as const;
  const event = { kind: "event", event: "project_opened" } as const;

  it("follow the policy of the job", () => {
    const late = { trigger: once, planned: "2026-12-23T09:00Z", now: "2026-12-23T12:00Z" };
    const row = missed(1, "2026-12-23T09:00", "2026-12-23T09:00", "off");
    expect(decided({ ...late, policy: "skip" })).toBe(
      `skipped_missed 2026-12-23T09:00Z next null ${row}`,
    );
    expect(decided({ ...late, policy: "run_once" })).toBe(`run 2026-12-23T09:00Z next null ${row}`);
    expect(decided({ ...late, policy: "run_all" })).toBe(`run 2026-12-23T09:00Z next null ${row}`);
    const event_ = { ...late, trigger: event, planned: "2026-12-23T09:00:00.001Z" };
    expect(decided({ ...event_, policy: "skip" })).toMatch(/^skipped_missed .* next null/);
  });

  it("run after the work that kept the job busy", () => {
    const busy = { planned: "2026-12-23T09:00:00.001Z", now: "2026-12-23T09:30Z" };
    expect(
      decided({ ...busy, trigger: event, policy: "skip", awakeSince: "2026-12-23T08:00Z" }),
    ).toMatch(/^run 2026-12-23T09:00:00.001Z next null/);
  });
});

describe("the nights when clocks change", () => {
  const daily = { trigger: cron("30 3 * * *"), zone: "Europe/Athens" };
  it("give one run each", () => {
    expect(decided({ ...daily, planned: "2026-10-25T00:30Z", now: "2026-10-25T00:30:01Z" })).toBe(
      "run 2026-10-25T00:30Z next 2026-10-26T01:30Z",
    );
    expect(decided({ ...daily, planned: "2026-03-29T01:00Z", now: "2026-03-29T01:00:01Z" })).toBe(
      "run 2026-03-29T01:00Z next 2026-03-30T00:30Z",
    );
  });

  it("give one run also when the computer slept through them", () => {
    expect(decided({ ...daily, planned: "2026-10-25T00:30Z", now: "2026-10-25T06:00Z" })).toMatch(
      /^run 2026-10-25T00:30Z next 2026-10-26T01:30Z .*"missed":1,/,
    );
  });
});
