/** How far a long call is (plan H13): when a person hears of it, and how rarely. The way from a real server stands in `packages/mcp/test/stdio.test.ts`. */
import { describe, expect, it } from "vitest";
import { TestClock } from "../../runtime/test/support/made-up.ts";
import { Pace, type Progress } from "../src/run/progress.ts";

function paced() {
  const clock = new TestClock();
  const told: Progress[] = [];
  return { clock, told, pace: new Pace(clock, (now) => told.push(now)) };
}

describe("how far a call is", () => {
  it("is not told of a call that ends at once", () => {
    const { clock, told, pace } = paced();
    pace.hear({ done: 1, of: 2 });
    clock.pass(1_999);
    pace.end();
    clock.pass(60_000);
    expect(told).toEqual([]);
  });

  it("is told after two seconds with the newest word, and a last word before a silence is not lost", () => {
    const { clock, told, pace } = paced();
    pace.hear({ done: 1, of: 10 });
    pace.hear({ done: 2, of: 10 });
    clock.pass(2_000);
    expect(told).toEqual([{ done: 2, of: 10 }]);
    pace.hear({ done: 9, of: 10, text: "almost" });
    clock.pass(1_000);
    expect(told).toHaveLength(1);
    clock.pass(1_000);
    expect(told.at(-1)).toEqual({ done: 9, of: 10, text: "almost" });
  });

  it("is not told twice in the same words", () => {
    const { clock, told, pace } = paced();
    for (let second = 0; second < 60; second += 1) {
      pace.hear({ done: 3, of: 10 });
      clock.pass(1_000);
    }
    expect(told).toHaveLength(1);
  });

  it("is told more rarely the longer it takes, so an hour leaves less than a hundred lines", () => {
    const { clock, told, pace } = paced();
    for (let step = 0; step < 36_000; step += 1) {
      pace.hear({ done: step });
      clock.pass(100);
    }
    expect(told.length).toBeGreaterThan(40);
    expect(told.length).toBeLessThan(100);
  });

  it("has arrived when the call is over, so nothing of it comes behind the answer", async () => {
    const clock = new TestClock();
    const arrived: Progress[] = [];
    const pace = new Pace(clock, async (now) => {
      await new Promise((done) => setTimeout(done, 20));
      arrived.push(now);
    });
    pace.hear({ done: 1 });
    clock.pass(2_000);
    await pace.end();
    expect(arrived).toEqual([{ done: 1 }]);
  });
});
