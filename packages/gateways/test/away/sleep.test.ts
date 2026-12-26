/**
 * A sleep of the computer, seen from the clock: the wall clock went on while the running time stood still (plan §13, away mode and
 * waking up). `SimClock` does what macOS does: `sleep` moves the date and not the running time.
 */
import { SimClock } from "@harness/cron";
import { describe, expect, it } from "vitest";
import { SleepWatch } from "../../src/away/sleep.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("SleepWatch", () => {
  it("ten minutes, eight hours and three days of sleep are each seen once, and the running time is not counted", () => {
    const clock = new SimClock("2026-12-26T08:00:00Z");
    const watch = new SleepWatch(clock);
    clock.advance(1_000);
    expect(watch.look()).toBe(0);
    clock.sleep(10 * MINUTE);
    expect(watch.look()).toBe(10 * MINUTE);
    expect(watch.look()).toBe(0);
    clock.sleep(8 * HOUR);
    expect(watch.look()).toBe(8 * HOUR);
    clock.sleep(3 * DAY);
    expect(watch.look()).toBe(3 * DAY);
    expect(watch.look()).toBe(0);
  });

  it("a clock that is set back, or moved by a small correction, is no sleep", () => {
    const clock = new SimClock("2026-12-26T08:00:00Z");
    const watch = new SleepWatch(clock);
    clock.set("2026-12-26T07:00:00Z");
    expect(watch.look()).toBe(0);
    clock.set("2026-12-26T07:00:05Z");
    expect(watch.look()).toBe(0);
  });

  it("a clock that is set back while the computer sleeps is still seen as the sleep, net of the change", () => {
    const clock = new SimClock("2026-12-26T08:00:00Z");
    const watch = new SleepWatch(clock);
    clock.sleep(8 * HOUR);
    clock.set("2026-12-26T14:00:00Z");
    expect(watch.look()).toBe(6 * HOUR);
  });
});
