/** What a scheduler gives to a program that has just woken up: it waits before its look, it looks when it is told, and it lets that program tell what was skipped. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Lab, remind } from "./support/lab.ts";
import { HOUR, MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

const skipping = (name: string, channel: string) =>
  lab.job({ name, channel, policy: "skip", does: remind("νερό") });

describe("a scheduler after a sleep", () => {
  it("looks at no job before its program says so, also when that takes long", async () => {
    lab = await Lab.open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "ωριαία", does: remind("νερό") });
    const { promise, resolve } = Promise.withResolvers<void>();
    let asked = 0;
    const scheduler = lab.scheduler({
      lookEveryMs: 20,
      before: () => {
        asked += 1;
        return promise;
      },
    });
    lab.clock.advance(MINUTE);
    scheduler.start();
    await vi.waitFor(() => expect(asked).toBe(1));
    // The kernel has been asked something else meanwhile, and no moment was decided.
    expect(await lab.history(job)).toEqual([]);
    resolve();
    await vi.waitFor(async () => expect(await lab.rows(job)).toEqual(["10:00 succeeded"]), 20_000);
    expect(asked).toBeGreaterThan(1);
    await scheduler.stop();
  });

  it("tells the skipped moments of the other channels itself, and leaves out the one that its program tells", async () => {
    lab = await Lab.open("2026-12-23T09:59:00Z");
    await skipping("δική της", "chat-1");
    await skipping("του προγράμματος", "chat-2");
    const scheduler = lab.scheduler({ isToldElsewhere: (channel) => channel === "chat-2" });
    expect(await scheduler.tick()).toBe("working");
    lab.clock.advance(3 * HOUR);
    expect(await scheduler.lookNow()).toBe("working");
    const skipped = lab.outbox().filter(({ payload }) => payload.kind === "cron_skipped");
    expect(skipped.map(({ target }) => target)).toEqual(["chat-1"]);
    // Nothing is lost by it: the record of the kernel has both.
    expect(lab.notices.filter(({ kind }) => kind === "skipped")).toHaveLength(2);
  });
});
