/**
 * A long answer is cut to the length of a message. The cut may fall into the middle of a picture sign, and half of one is no text: the kernel
 * reads no such line, and a scheduler that says it again and again would leave the job at work for ever.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Lab, taskText } from "./support/lab.ts";
import { MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

/** A picture sign has two units, and the cut comes between them. */
const longAs = (most: number): string => `${"ω".repeat(most - 1)}🙂 and more`;

async function atWork(): Promise<{
  job: Awaited<ReturnType<Lab["job"]>>;
  scheduler: ReturnType<Lab["scheduler"]>;
  run_id: string;
}> {
  lab = await Lab.open("2026-12-23T09:59:00Z");
  const job = await lab.job({ name: "long", does: taskText("work"), channel: "chat-1" });
  const scheduler = lab.scheduler();
  lab.clock.advance(MINUTE);
  await scheduler.tick();
  await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
  return { job, scheduler, run_id: lab.started[0]?.contract.run_id ?? "" };
}

describe("an answer that is cut in the middle of a picture sign", () => {
  it("ends its execution, and is told once", async () => {
    const { job, run_id } = await atWork();
    await lab.endRun(run_id, "succeeded");
    const answer = longAs(2_000);
    lab.leave(run_id, answer);
    await expect.poll(() => lab.rows(job), { timeout: 20_000 }).toEqual(["10:00 succeeded"]);
    expect(lab.outbox().map(({ payload }) => payload.text)).toEqual([answer]);
  });

  it("does so too when it comes from the record of a run whose scheduler is gone", async () => {
    const { job, scheduler, run_id } = await atWork();
    await lab.kill(scheduler);
    await lab.endRun(run_id, "succeeded");
    const next = lab.scheduler({ answerOf: async () => longAs(20_000) });
    await vi.waitFor(async () => expect(await next.tick()).toBe("working"), 60_000);
    await expect.poll(() => lab.rows(job), { timeout: 20_000 }).toEqual(["10:00 succeeded"]);
    const [told, ...more] = lab.outbox();
    expect(more).toEqual([]);
    expect(String(told?.payload.text)).toHaveLength(20_000);
  });
});
