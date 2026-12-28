/**
 * A run of a job that nobody works on any more (M6.5-R25): its worker died together with its scheduler, or the kernel died and took the right of
 * every worker with it. The next scheduler does not wait for such a run until its deadline: the kernel ends it with that reason. The runs, the
 * kernel and the signs of life are real, and the clock of the scheduler stands still, so no deadline can end them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Scheduler } from "../src/scheduler.ts";
import { type Goal, Lab, taskText } from "./support/lab.ts";
import { MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

/** A job whose worker has its run, and whose scheduler is gone. */
async function left(goal: Goal) {
  lab = await Lab.open("2026-12-23T09:59:00Z");
  const job = await lab.job({ name: "νυχτερινή", does: taskText(goal), channel: "chat-1" });
  const first = lab.scheduler();
  lab.clock.advance(MINUTE);
  await first.tick();
  await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
  await lab.kill(first);
  expect(lab.problems).toEqual([]);
  return { job, run_id: lab.started[0]?.contract.run_id ?? "" };
}

async function next(): Promise<Scheduler> {
  const scheduler = lab.scheduler();
  await vi.waitFor(async () => expect(await scheduler.tick()).toBe("working"), 60_000);
  return scheduler;
}

const runOf = async (run_id: string) => (await lab.owner()).call("run.get", { run_id });

describe("a run whose worker is gone", () => {
  it.each([
    ["had not done a step of it", "begin", "accepted"],
    ["was in the middle of it", "work", "running"],
    ["waited for a person", "ask", "waiting_input"],
  ] as const)(
    "because it %s when it died is ended with its reason, and its job goes on",
    async (_what, goal, state) => {
      const { job, run_id } = await left(goal);
      expect(await runOf(run_id)).toMatchObject({ state });
      await lab.killWorker(run_id);
      const second = await next();
      await second.settled();
      expect(await runOf(run_id)).toMatchObject({ state: "failed", state_reason: "crashed" });
      expect(await lab.history(job)).toMatchObject([
        { status: "failed", summary: { reason: "worker_ended" } },
      ]);
      expect(lab.started).toHaveLength(1);
      expect(lab.outbox().map(({ payload }) => payload.kind)).toEqual(["cron_result"]);
    },
  );

  it.each(["begin", "work"] as const)(
    "because the kernel was killed (%s) is ended by the next kernel, and nothing runs twice",
    async (goal) => {
      const { job, run_id } = await left(goal);
      await lab.killKernel();
      await lab.startKernel();
      const second = await next();
      await second.settled();
      expect(await runOf(run_id)).toMatchObject({ state: "failed", state_reason: "crashed" });
      expect(await lab.rows(job)).toEqual(["10:00 failed"]);
      expect(lab.started).toHaveLength(1);
    },
  );

  it("is not taken from a worker that lives and is only silent for longer than the kernel waits", async () => {
    const { job, run_id } = await left("ask");
    const second = await next();
    // Longer than the five seconds after which the kernel would count a worker as lost, and than two looks for one.
    await new Promise((done) => setTimeout(done, 8_000));
    expect(await runOf(run_id)).toMatchObject({ state: "waiting_input" });
    expect(second.running).toEqual([job.job_id]);
    await lab.answered(run_id);
    await lab.finish(run_id, "succeeded");
    await second.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
  });
});
