/**
 * A run that a person asks for (guide, "Run it now"): one yes of the kernel gives one run, whatever else stands against the moment. The
 * clock of these tests is behind the one of the kernel, so every planned moment is over for the kernel, as after a missed one.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CronService } from "../src/service.ts";
import { Lab, taskText } from "./support/lab.ts";
import { HOUR, live, look, MINUTE } from "./support/steps.ts";

let lab: Lab;
let service: CronService;
afterEach(() => lab.close());

const open = async (start: string): Promise<void> => {
  lab = await Lab.open(start);
  service = await lab.service();
};
type Job = Awaited<ReturnType<Lab["job"]>>;
/** What began, oldest first, with the seconds. */
const begun = async (job: Job): Promise<string[]> =>
  (await lab.history(job))
    .filter(({ status }) => !status.startsWith("skipped"))
    .map(({ scheduled_utc, status }) => `${scheduled_utc.slice(11, 19)} ${status}`)
    .reverse();
const NIGHT = { start_local: "22:00", end_local: "07:00" };

describe("a run now", () => {
  it.each([
    ["skip", ["12:00 skipped_missed", "12:30 succeeded"]],
    ["run_once", ["12:00 succeeded"]],
  ] as const)(
    "is one run after missed moments with the policy %s, however often it was asked for",
    async (policy, rows) => {
      await open("2025-12-23T09:30:00Z");
      const job = await lab.job({ name: "κάθε ώρα", policy });
      lab.clock.sleep(3 * HOUR);
      await service.runNow(job.job_id);
      await service.runNow(job.job_id);
      const scheduler = lab.scheduler();
      await live(lab, scheduler, 0);
      for (let looks = 0; looks < 3; looks += 1) await look(scheduler);
      await scheduler.stop();
      await look(lab.scheduler());
      expect(await lab.rows(job)).toEqual(rows);
      expect(lab.started).toHaveLength(1);
      expect(await lab.read(job)).toMatchObject({ next_run_utc: "2025-12-23T13:00:00.000Z" });
      expect(await lab.read(job)).not.toHaveProperty("asked_utc");
    },
  );

  it("starts the first of many missed ones at once in quiet hours, and the others wait", async () => {
    await open("2025-12-23T19:30:00Z");
    const job = await lab.job({ name: "all", policy: "run_all", quiet: NIGHT });
    lab.clock.sleep(3 * HOUR);
    const scheduler = lab.scheduler();
    await look(scheduler);
    expect(await begun(job)).toEqual([]);
    await service.runNow(job.job_id);
    for (let looks = 0; looks < 3; looks += 1) await look(scheduler);
    expect(await begun(job)).toEqual(["20:00:00 succeeded"]);
  });

  it("outlives the kernel and the scheduler", async () => {
    await open("2025-12-23T09:30:00Z");
    const job = await lab.job({ name: "skip", policy: "skip" });
    const first = lab.scheduler();
    await look(first);
    await first.stop();
    lab.clock.sleep(HOUR);
    await service.runNow(job.job_id);
    await lab.stopKernel();
    await lab.startKernel();
    const second = lab.scheduler();
    await look(second);
    await look(second);
    expect(await begun(job)).toEqual(["10:30:00 succeeded"]);
  });

  it("while the job runs is one more run after it", async () => {
    await open("2025-12-23T09:59:00Z");
    const does = taskText("work", { deadline_minutes: 600 });
    const job = await lab.job({ name: "long", policy: "skip", does });
    const scheduler = lab.scheduler();
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    lab.clock.advance(90 * MINUTE);
    await scheduler.tick();
    await service.runNow(job.job_id);
    await service.runNow(job.job_id);
    await scheduler.tick();
    expect(lab.started).toHaveLength(1);
    await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await scheduler.settled();
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(2), 60_000);
    await lab.finish(lab.started[1]?.contract.run_id ?? "", "succeeded");
    await scheduler.settled();
    await look(scheduler);
    expect(await begun(job)).toEqual(["10:00:00 succeeded", "11:30:00 succeeded"]);
  });

  it("starts a timer that waits for the end of the quiet hours, which then does not come again", async () => {
    await open("2025-12-23T21:59:00Z");
    const trigger = { kind: "once", at_utc: "2025-12-23T22:30:00Z" } as const;
    const job = await lab.job({ name: "χρονόμετρο", trigger, quiet: NIGHT });
    const scheduler = lab.scheduler();
    await live(lab, scheduler, 60, 10);
    expect(await lab.rows(job)).toEqual([]);
    await service.runNow(job.job_id);
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["22:30 succeeded"]);
    await live(lab, scheduler, 10 * 60, 60);
    expect(await lab.rows(job)).toHaveLength(1);
  });

  it("of a job that waits for an event starts in quiet hours, and the event itself does not", async () => {
    await open("2025-12-23T23:10:00Z");
    const trigger = { kind: "event", event: "project_opened" } as const;
    const job = await lab.job({ name: "άνοιγμα", trigger, quiet: NIGHT });
    const scheduler = lab.scheduler();
    await service.runNow(job.job_id);
    await look(scheduler);
    expect(await begun(job)).toEqual(["23:10:00 succeeded"]);
  });

  it("waits for room as long as it takes, and is never skipped for that", async () => {
    await open("2025-12-23T09:10:00Z");
    const job = await lab.job({ name: "patient", policy: "skip" });
    const scheduler = lab.scheduler();
    await look(scheduler);
    lab.waits = ["memory"];
    await service.runNow(job.job_id);
    await live(lab, scheduler, 40, 5);
    expect(await lab.rows(job)).toEqual([]);
    expect(lab.notices).toMatchObject([{ kind: "held", waitsFor: ["memory"] }]);
    lab.waits = [];
    await look(scheduler);
    expect(await begun(job)).toEqual(["09:50:00 succeeded"]);
  });

  it("takes the planned moment that comes meanwhile along, which then waits as long and is not skipped", async () => {
    await open("2025-12-23T09:50:00Z");
    const job = await lab.job({ name: "υπομονετική", policy: "skip", trigger: "0 10 * * *" });
    const scheduler = lab.scheduler();
    lab.waits = ["memory"];
    await service.runNow(job.job_id);
    // A planned moment alone gives up after half an hour.
    await live(lab, scheduler, 60, 5);
    expect(await lab.rows(job)).toEqual([]);
    lab.waits = [];
    await look(scheduler);
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(await lab.read(job)).not.toHaveProperty("asked_utc");
  });

  it("that waits when the job is paused comes with the resume", async () => {
    await open("2025-12-23T09:59:00Z");
    const job = await lab.job({ name: "σπασμένη", does: taskText("work") });
    const scheduler = lab.scheduler();
    for (let failures = 1; failures <= 5; failures += 1) {
      lab.clock.set(`2025-12-23T${String(9 + failures).padStart(2, "0")}:00:01Z`);
      await scheduler.tick();
      await vi.waitFor(() => expect(lab.started).toHaveLength(failures), 60_000);
      if (failures === 5) await service.runNow(job.job_id);
      await lab.finish(lab.started[failures - 1]?.contract.run_id ?? "", "failed");
      await scheduler.settled();
    }
    await look(scheduler);
    expect(await lab.read(job)).toMatchObject({ enabled: false, consecutive_failures: 5 });
    expect(lab.started).toHaveLength(5);
    await service.resume(job.job_id);
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(6), 60_000);
    await lab.finish(lab.started[5]?.contract.run_id ?? "", "succeeded");
    await scheduler.settled();
    await look(scheduler);
    expect(lab.started).toHaveLength(6);
  });

  it("of a timer that is paused before it begins comes with the resume, also after the time of the timer", async () => {
    await open("2025-12-23T09:10:00Z");
    const trigger = { kind: "once", at_utc: "2025-12-23T10:00:00Z" } as const;
    const job = await lab.job({ name: "timer", trigger, policy: "skip" });
    const other = await lab.job({ name: "other timer", trigger });
    lab.waits = ["memory"];
    const scheduler = lab.scheduler();
    await service.runNow(job.job_id);
    await look(scheduler);
    for (const { job_id } of [job, other]) await service.pause(job_id);
    lab.clock.sleep(HOUR);
    lab.waits = [];
    await look(scheduler);
    expect(lab.started).toEqual([]);
    await service.resume(job.job_id);
    await look(scheduler);
    expect(await begun(job)).toEqual(["10:10:00 succeeded"]);
    // Nobody asked for this one, and a paused job cannot be asked for. The refusal names a way that exists.
    await expect(service.resume(other.job_id)).rejects.toMatchObject({
      code: "ERR_CRON_NEVER",
      message: "the time of this timer has passed; make a new one",
    });
  });

  it("does not wait for a clock that was ahead when it was asked for", async () => {
    // The kernel's clock is years ahead of this one.
    await open("2025-12-23T09:10:00Z");
    const job = await lab.job({ name: "hourly" });
    const scheduler = lab.scheduler();
    await look(scheduler);
    await service.runNow(job.job_id);
    await look(scheduler);
    expect(await begun(job)).toEqual(["09:10:00 succeeded"]);
    expect((await lab.read(job)).next_run_utc).toBe("2025-12-23T10:00:00.000Z");
  });

  it("of a paused job is refused, and nothing waits", async () => {
    await open("2025-12-23T09:10:00Z");
    const job = await lab.job({ name: "κλειστή" });
    await service.pause(job.job_id);
    await expect(service.runNow(job.job_id)).rejects.toMatchObject({
      code: "ERR_INVALID_TRANSITION",
    });
    await service.resume(job.job_id);
    await look(lab.scheduler());
    expect(await lab.rows(job)).toEqual([]);
  });
});
