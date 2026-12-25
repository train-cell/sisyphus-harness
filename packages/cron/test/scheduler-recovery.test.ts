import { afterEach, describe, expect, it, vi } from "vitest";
import { Lab, taskText } from "./support/lab.ts";
import { HOUR, look, MINUTE } from "./support/steps.ts";
import { systemCall } from "./support/system.ts";

let lab: Lab;
afterEach(() => lab.close());

const open = async (start: string): Promise<void> => {
  lab = await Lab.open(start);
};

describe("a scheduler that never hears the answer to a start", () => {
  it("looks what became of it, so the job goes on and nothing runs twice", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "ωριαία", does: taskText("succeed") });
    let isLost = false;
    const scheduler = lab.scheduler();
    lab.loseAnswer((method, params) => {
      const isFirst = !isLost && method === "cron.record_execution" && params.status === "running";
      isLost ||= isFirst;
      return isFirst;
    });
    for (const step of [MINUTE, 5_000, HOUR, 5_000]) {
      lab.clock.advance(step);
      await look(scheduler);
    }
    expect(isLost).toBe(true);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded", "11:00 succeeded"]);
    expect(lab.started).toHaveLength(2);
    expect(lab.notices.map(({ kind }) => kind)).toContain("taken_over");
  });
});

describe("a scheduler that hears nothing when it wants to take a run over", () => {
  it("asks again with its next look, also for a timer, which has no next moment", async () => {
    await open("2026-12-23T09:59:00Z");
    const does = taskText("work", { deadline_minutes: 600 });
    const trigger = { kind: "once", at_utc: "2026-12-23T10:00:00Z" } as const;
    const job = await lab.job({ name: "χρονόμετρο", trigger, does, channel: "chat-1" });
    const first = lab.scheduler();
    lab.clock.advance(MINUTE);
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    await lab.kill(first);
    let lost = 0;
    lab.loseAnswer((method) => method === "cron.history" && ++lost === 1);
    const second = lab.scheduler();
    await vi.waitFor(async () => expect(await second.tick()).toBe("working"), 60_000);
    expect(lost).toBe(1);
    expect(second.running).toEqual([]);
    lab.clock.advance(5_000);
    await second.tick();
    expect(second.running).toEqual([job.job_id]);
    await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await second.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(lab.outbox().map(({ payload }) => payload.kind)).toEqual(["cron_result"]);
    expect(lab.started).toHaveLength(1);
  });
});

describe("a scheduler that is killed", () => {
  const start = async (goal: "work" | "succeed") => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "νυχτερινή", does: taskText(goal), channel: "chat-1" });
    const first = lab.scheduler();
    lab.clock.advance(MINUTE);
    return { job, first };
  };

  it("while its worker works leaves the run to the next one, and the result comes once", async () => {
    const { job, first } = await start("work");
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    await lab.kill(first);
    const second = lab.scheduler();
    await vi.waitFor(async () => expect(await second.tick()).toBe("working"), 60_000);
    expect(second.running).toEqual([job.job_id]);
    await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await second.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(lab.started).toHaveLength(1);
    expect(lab.outbox().map((message) => message.payload.kind)).toEqual(["cron_result"]);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({ lease_epoch: 1, tokens_used: 60 });
  });

  it("between the start and the first step has its job started by the next one", async () => {
    const { job, first } = await start("succeed");
    // The moment is begun in the kernel, and the program dies before it does anything more.
    const owner = await lab.owner();
    await first.stop();
    await systemCall(lab.home, "cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: "2026-12-23T10:00:00.000Z",
      at_utc: "2026-12-23T10:00:00.500Z",
      status: "running",
      next_run_utc: "2026-12-23T11:00:00.000Z",
    });
    expect(await owner.call("cron.history", { job_id: job.job_id })).toHaveLength(1);
    await look(lab.scheduler());
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(lab.started).toHaveLength(1);
  });

  it("long ago, before the first step, has its job neither started nor forgotten", async () => {
    const { job, first } = await start("succeed");
    await first.stop();
    await systemCall(lab.home, "cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: "2026-12-23T10:00:00.000Z",
      at_utc: "2026-12-23T10:00:00.500Z",
      status: "running",
      next_run_utc: "2026-12-23T11:00:00.000Z",
    });
    lab.clock.sleep(40 * MINUTE);
    await look(lab.scheduler());
    expect(await lab.history(job)).toMatchObject([
      { status: "failed", tokens_used: 0, summary: { reason: "interrupted" } },
    ]);
    expect(lab.started).toEqual([]);
  });

  it("long ago does not start the old work any more", async () => {
    const { job, first } = await start("work");
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    await lab.kill(first);
    lab.clock.sleep(31 * MINUTE);
    const second = lab.scheduler();
    await vi.waitFor(async () => expect(await second.tick()).toBe("working"), 60_000);
    await second.settled();
    expect(await lab.rows(job)).toEqual(["10:00 failed"]);
    expect(lab.started).toHaveLength(1);
  });

  it("but still writes cannot change what the next one has", async () => {
    const { job, first } = await start("work");
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    const [open] = await lab.history(job);
    // Another scheduler took it over while this one could not see it.
    await systemCall(lab.home, "cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: open?.scheduled_utc,
      at_utc: "2026-12-23T10:05:00.000Z",
      status: "running",
      lease_epoch: 0,
    });
    await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await first.settled();
    expect(lab.notices).toContainEqual({
      kind: "problem",
      job: expect.objectContaining({ job_id: job.job_id }),
      code: "ERR_STALE_LEASE",
    });
    expect(await lab.rows(job)).toEqual(["10:00 running"]);
  });
});

describe("a kernel that is gone for a while", () => {
  it("is waited for, and an end that could not be written is written later", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly", does: taskText("work") });
    const scheduler = lab.scheduler();
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    const run_id = lab.started[0]?.contract.run_id ?? "";
    await lab.endRun(run_id, "succeeded");
    await lab.stopKernel();
    lab.leave(run_id);
    expect(await scheduler.tick()).toBe("offline");
    await lab.startKernel();
    await scheduler.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    lab.clock.advance(HOUR);
    expect(await scheduler.tick()).toBe("working");
    expect(scheduler.running).toEqual([job.job_id]);
  });
});
