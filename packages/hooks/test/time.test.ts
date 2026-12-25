/** The two rules of time that this package has a second time, next to those of the runtime. */
import { describe, expect, it } from "vitest";
import { endOfTime } from "../../runtime/src/loop/spend.ts";
import { contractOf, START, TestClock } from "../../runtime/test/support/contract.ts";
import { endOfRun, LATE, within } from "../src/time.ts";

describe("the end of the time of a run", () => {
  const at = (ms: number) => new Date(START + ms).toISOString();
  it.each([
    ["no limit", {}, undefined],
    ["its own limit", { max_wall_ms: 6_000 }, undefined],
    ["a deadline", {}, at(14_000)],
    ["a limit before the deadline", { max_wall_ms: 1_000 }, at(60_000)],
    ["a deadline before the limit", { max_wall_ms: 600_000 }, at(60_000)],
    ["a deadline that is over", {}, at(-1)],
  ])("is the one of the runtime: %s", (_name, caps, deadline) => {
    const contract = contractOf({
      caps,
      ...(deadline === undefined ? {} : { deadline_utc: deadline }),
    });
    for (const graceMs of [0, 250, 5_000]) {
      const theirs = endOfTime(contract, at(0), graceMs);
      expect(endOfRun(contract, at(0), graceMs)).toBe(theirs?.at ?? null);
    }
  });
});

describe("waiting for a hook", () => {
  it("has no limit as long as nobody stops the run", async () => {
    const clock = new TestClock();
    const work = Promise.withResolvers<string>();
    const waiting = within(work.promise, new AbortController().signal, clock, 100);
    clock.pass(1_000_000);
    work.resolve("έτοιμο");
    expect(await waiting).toBe("έτοιμο");
  });

  it.each(["before", "while"])("ends in time when the stop came %s it", async (when) => {
    const clock = new TestClock();
    const stop = new AbortController();
    if (when === "before") stop.abort();
    const waiting = within(new Promise(() => undefined), stop.signal, clock, 100);
    stop.abort();
    clock.pass(100);
    expect(await waiting).toBe(LATE);
  });

  it("gives an error on", async () => {
    const work = Promise.reject(new Error("χάλασε"));
    const waiting = within(work, new AbortController().signal, new TestClock(), 100);
    await expect(waiting).rejects.toThrow("χάλασε");
  });
});
