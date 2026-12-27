/**
 * An end of a job that the kernel refuses to write down. Before, the scheduler tried it for ever: the job kept its place, it never ran again, and
 * nobody was told. The refusal here is a real one of the kernel: half of a sign, which no text can hold.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Lab, taskText } from "./support/lab.ts";
import { HOUR, MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

describe("an end that the kernel refuses", () => {
  it("is written as a failure that says so, the person is told once, and the job runs again", async () => {
    lab = await Lab.open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "νυχτερινή", does: taskText("work"), channel: "chat-1" });
    const scheduler = lab.scheduler();
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    const first = lab.started[0]?.contract.run_id ?? "";
    await lab.endRun(first, "succeeded");
    lab.leave(first, "έτοιμο \ud800");
    await vi.waitFor(() => expect(scheduler.running).toEqual([]), 60_000);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({
      status: "failed",
      tokens_used: 60,
      delivery_status: "queued",
      summary: { reason: "record" },
    });
    const messages = lab.outbox().map(({ payload }) => payload);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toContain("ο πυρήνας δεν δέχτηκε να γράψει το αποτέλεσμά της");

    lab.clock.advance(HOUR);
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(2), 60_000);
    await lab.finish(lab.started[1]?.contract.run_id ?? "", "succeeded");
    await scheduler.settled();
    expect(await lab.rows(job)).toEqual(["10:00 failed", "11:00 succeeded"]);
  }, 120_000);
});
