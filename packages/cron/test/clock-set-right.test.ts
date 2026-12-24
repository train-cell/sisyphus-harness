/**
 * A clock that was wrong for a while (guide, "When clocks change"). The plan that it left far ahead does not keep a job silent, the
 * person reads that it was planned again, and no moment gets a second run.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Scheduler } from "../src/scheduler.ts";
import { Lab, remind, taskText } from "./support/lab.ts";
import { HOUR, live, look, MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

const open = async (start: string): Promise<Scheduler> => {
  lab = await Lab.open(start);
  return lab.scheduler();
};
type Job = Awaited<ReturnType<Lab["job"]>>;
/** The runs on the right clock, oldest first: "23T10:00". */
const runs = async (job: Job): Promise<string[]> =>
  (await lab.history(job))
    .filter(({ scheduled_utc, status }) => status === "succeeded" && scheduled_utc < "2027")
    .map(({ scheduled_utc }) => scheduled_utc.slice(8, 16))
    .reverse();
const told = (): string[] =>
  lab
    .outbox()
    .filter(({ payload }) => payload.kind === "cron_planned_again")
    .map(({ payload }) => String(payload.text));
const plannedAgain = () => lab.notices.filter(({ kind }) => kind === "planned_again");

describe("a clock that was a year ahead for one look", () => {
  it.each(["skip", "run_once", "run_all"] as const)(
    "leaves no job with the policy %s silent, and the person reads why",
    async (policy) => {
      const scheduler = await open("2026-12-23T09:30:00Z");
      const job = await lab.job({ name: "κάθε ώρα", policy, channel: "chat-1", does: remind("α") });
      await look(scheduler);
      lab.clock.set("2027-12-23T09:30:00Z");
      await look(scheduler);
      lab.clock.set("2026-12-23T09:31:00Z");
      await look(scheduler);
      await live(lab, scheduler, 4 * 60, 30);
      expect(await runs(job)).toEqual(["23T10:00", "23T11:00", "23T12:00", "23T13:00"]);
      const [text, ...more] = told();
      expect(more).toEqual([]);
      expect(text).toMatch(
        /^Το ρολόι του υπολογιστή γύρισε πίσω, και αυτές οι εργασίες προγραμματίστηκαν ξανά:\n- «κάθε ώρα»: επόμενη 2026-12-23 10:00, αντί για 2027-12-23 \d\d:00$/,
      );
      expect(plannedAgain()).toMatchObject([
        { job: { name: "κάθε ώρα" }, from: expect.stringMatching(/^2027/), to: "2026-12-23 10:00" },
      ]);
    },
  );

  it("holds back no message that it wrote, and the messages stay in their order", async () => {
    const scheduler = await open("2026-12-23T09:30:00Z");
    await lab.job({ name: "κάθε ώρα", channel: "chat-1", does: remind("α") });
    await lab.job({ name: "skipping", policy: "skip", channel: "chat-2", does: remind("b") });
    await look(scheduler);
    lab.clock.set("2027-12-23T09:30:00Z");
    await look(scheduler);
    lab.clock.set("2026-12-23T09:31:00Z");
    const wrote = lab.outbox();
    expect(wrote.map(({ payload }) => payload.kind).sort()).toEqual([
      "cron_result",
      "cron_skipped",
    ]);
    const now = lab.clock.now().getTime();
    expect(wrote.filter(({ due }) => Date.parse(due) > now)).toEqual([]);
    // The outbox sends the earliest first, so messages that wait there together keep their order.
    await live(lab, scheduler, 120, 30);
    const results = lab.outbox().filter(({ target }) => target === "chat-1");
    const due = results.slice(1).map((message) => Date.parse(message.due));
    expect(due).toHaveLength(2);
    expect(due).toEqual([...new Set(due)].sort((a, b) => a - b));
  });

  it("has timers whose time came with it: one ran, and the person reads that the other was skipped", async () => {
    const scheduler = await open("2026-12-23T09:30:00Z");
    const trigger = { kind: "once", at_utc: "2026-12-24T09:00:00Z" } as const;
    const ran = await lab.job({ name: "runs", trigger, channel: "chat-1", does: remind("a") });
    const lost = await lab.job({ name: "skips", trigger, policy: "skip", channel: "chat-1" });
    await look(scheduler);
    lab.clock.set("2027-12-23T09:30:00Z");
    await look(scheduler);
    lab.clock.set("2026-12-23T09:31:00Z");
    await live(lab, scheduler, 48 * 60, 6 * 60);
    expect(await lab.rows(ran)).toEqual(["09:00 succeeded"]);
    expect(await lab.rows(lost)).toEqual(["09:00 skipped_missed"]);
    const kinds = lab.outbox().map(({ payload }) => payload.kind);
    expect(kinds.sort()).toEqual(["cron_result", "cron_skipped"]);
    expect(plannedAgain()).toEqual([]);
  });

  it("keeps the count of failures, and leaves a paused job alone", async () => {
    const scheduler = await open("2026-12-23T07:59:00Z");
    const failing = await lab.job({ name: "σπασμένη", does: taskText("fail") });
    const paused = await lab.job({ name: "κλειστή" });
    await live(lab, scheduler, 1);
    await live(lab, scheduler, 60, 60);
    lab.clock.set("2027-12-23T09:30:00Z");
    await look(scheduler);
    await (await lab.service()).pause(paused.job_id);
    const { next_run_utc } = await lab.read(paused);
    lab.clock.set("2026-12-23T09:31:00Z");
    await look(scheduler);
    expect(await lab.read(failing)).toMatchObject({
      enabled: true,
      consecutive_failures: 3,
      next_run_utc: "2026-12-23T10:00:00.000Z",
    });
    expect(await lab.read(paused)).toMatchObject({ enabled: false, next_run_utc });
    await live(lab, scheduler, 29, 29);
    expect((await lab.read(failing)).consecutive_failures).toBe(4);
  });

  it("tells about all jobs of a channel in one message, in English too", async () => {
    const scheduler = await open("2026-12-23T09:30:00Z");
    for (const name of ["first", "second"]) {
      await lab.job({ name, policy: "skip", channel: "chat-1", trigger: "0 9 * * *" });
    }
    await lab.job({ name: "other", policy: "skip", channel: "chat-2", timezone: "Europe/Athens" });
    lab.clock.set("2028-01-10T11:00:30Z");
    await look(scheduler);
    lab.clock.set("2026-12-23T09:31:00Z");
    await look(scheduler);
    await look(scheduler);
    const head = "The clock of the computer went back, and these jobs were planned again:";
    expect(told().sort()).toEqual([
      `${head}\n- "first": next 2026-12-24 09:00, instead of 2028-01-11 09:00\n- "second": next 2026-12-24 09:00, instead of 2028-01-11 09:00`,
      `${head}\n- "other": next 2026-12-23 12:00, instead of 2028-01-10 14:00`,
    ]);
  });

  it("plans a job again for a time outside its quiet hours", async () => {
    const quiet = { start_local: "22:00", end_local: "07:00" };
    const scheduler = await open("2026-12-23T21:30:00Z");
    const job = await lab.job({ name: "ήσυχη", quiet });
    await look(scheduler);
    lab.clock.set("2027-12-23T12:30:00Z");
    await look(scheduler);
    lab.clock.set("2026-12-23T23:10:00Z");
    await look(scheduler);
    expect((await lab.read(job)).next_run_utc).toBe("2026-12-24T07:00:00.000Z");
    // In a usual night the plan lies behind the quiet hours too, and nobody is told anything.
    await live(lab, scheduler, 24 * 60, 30);
    expect(plannedAgain()).toHaveLength(1);
    expect(await runs(job)).toHaveLength(15);
  });

  it("does not hold back what an event started", async () => {
    const scheduler = await open("2026-12-23T09:30:00Z");
    const trigger = { kind: "event", event: "project_opened" } as const;
    const job = await lab.job({ name: "άνοιγμα", trigger });
    // The event came while the clock was ahead, and the scheduler sees it when the clock is right again.
    await lab.plan(job, "2027-12-23T09:30:00.000Z");
    await look(scheduler);
    expect(await runs(job)).toEqual(["23T09:30"]);
    expect((await lab.read(job)).next_run_utc).toBeNull();
  });
});

describe("a clock that was ahead for hours", () => {
  it("gives no moment a second run, and the job goes on at the first one without a run", async () => {
    const scheduler = await open("2026-12-23T09:30:00Z");
    const job = await lab.job({ name: "hourly", does: remind("a") });
    await look(scheduler);
    // Four hours ahead, for two hours and a half.
    lab.clock.advance(4 * HOUR);
    await live(lab, scheduler, 150, 10);
    expect(await runs(job)).toEqual(["23T13:00", "23T14:00", "23T15:00", "23T16:00"]);
    lab.clock.set("2026-12-23T12:00:30Z");
    lab.notices.length = 0;
    await live(lab, scheduler, 5 * 60, 10);
    // 13:00 to 16:00 had their runs already. The plan was right behind them, so there is nothing to tell.
    expect(await runs(job)).toEqual(["23T13:00", "23T14:00", "23T15:00", "23T16:00", "23T17:00"]);
    expect(plannedAgain()).toEqual([]);
  });

  it("and is a little wrong now moves no plan", async () => {
    const scheduler = await open("2026-12-23T02:00:30Z");
    const job = await lab.job({ name: "minute", trigger: "* * * * *", does: remind("a") });
    await look(scheduler);
    lab.clock.sleep(5 * HOUR);
    await look(scheduler);
    // After a sleep the clock is corrected by three minutes. The run at 07:00 stood for these minutes too.
    lab.clock.set("2026-12-23T06:57:30Z");
    await live(lab, scheduler, 4);
    expect(await runs(job)).toEqual(["23T07:00", "23T07:01"]);
    expect(plannedAgain()).toEqual([]);
  });

  it("does not take the time limit from a job that began then", async () => {
    const scheduler = await open("2026-12-23T09:59:00Z");
    const does = taskText("work", { deadline_minutes: 30 });
    const job = await lab.job({ name: "stuck", does });
    lab.clock.set("2027-12-23T10:00:00Z");
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    lab.clock.set("2026-12-23T10:00:00Z");
    lab.clock.advance(29 * MINUTE);
    await scheduler.tick();
    expect(scheduler.running).toEqual([job.job_id]);
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    await scheduler.settled();
    expect(await lab.history(job)).toMatchObject([
      { status: "failed", summary: { reason: "deadline" } },
    ]);
  });
});

describe("a clock that jumps both ways, again and again", () => {
  it.each([3, 11, 42])(
    "gives no moment two runs and leaves no job silent (seed %i)",
    async (seed) => {
      const scheduler = await open("2026-12-23T09:30:00Z");
      const jobs = [
        await lab.job({ name: "hourly", does: remind("a") }),
        await lab.job({ name: "skip", policy: "skip", trigger: "*/20 * * * *", does: remind("b") }),
        await lab.job({ name: "all", policy: "run_all", trigger: "30 * * * *", does: remind("c") }),
      ];
      let state = seed;
      const random = (below: number): number => {
        state = (state * 48_271) % 2_147_483_647;
        return state % below;
      };
      const service = await lab.service();
      for (let step = 0; step < 40; step += 1) {
        const jump = random(4);
        if (jump === 0) lab.clock.sleep((random(400 * 24) - 200 * 24) * HOUR);
        else if (jump === 1) lab.clock.sleep((random(240) - 120) * MINUTE);
        else lab.clock.advance(random(90) * MINUTE);
        if (random(6) === 0) await service.runNow(jobs[random(3)]?.job_id ?? "");
        await look(scheduler);
      }
      const started = lab.notices.flatMap((notice) =>
        notice.kind === "started" ? [`${notice.job.name} ${notice.execution.scheduled_utc}`] : [],
      );
      expect(started.length).toBeGreaterThan(10);
      expect(new Set(started).size).toBe(started.length);
      // Now the clock is right, in a year that had no run yet.
      lab.clock.set("2025-03-05T06:10:00Z");
      await live(lab, scheduler, 3 * 60, 5);
      for (const [job, count] of [
        [jobs[0], 3],
        [jobs[1], 9],
        [jobs[2], 3],
      ] as const) {
        const rows = job === undefined ? [] : await lab.history(job);
        const seen = rows.filter(
          ({ scheduled_utc, status }) =>
            status === "succeeded" &&
            scheduled_utc > "2025-03-05T06" &&
            scheduled_utc < "2025-03-06",
        );
        expect(seen).toHaveLength(count);
      }
    },
    60_000,
  );
});
