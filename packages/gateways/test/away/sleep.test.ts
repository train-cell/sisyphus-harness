/**
 * What a look after a sleep sees, on the two kinds of running clock (plan §13). The macOS kind counts through a sleep, the Linux kind stands
 * still through it. Each case is run on both, because the code cannot know which one the computer has.
 */
import { describe, expect, it } from "vitest";
import { SimClock } from "../../../cron/src/clock.ts";
import { SleepWatch } from "../../src/away/sleep.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe.each([
  { system: "macOS, the running time goes on through a sleep", runningThroughSleep: true },
  { system: "Linux, the running time stands still through a sleep", runningThroughSleep: false },
])("SleepWatch on $system", ({ runningThroughSleep }) => {
  const start = () => {
    const clock = new SimClock("2026-12-26T08:00:00Z", { runningThroughSleep });
    return { clock, watch: new SleepWatch(clock) };
  };
  // Only the date tells the length of a sleep on Linux, and both clocks tell it on macOS. Either way the recovery gets the same length.
  const kindOfSleep = runningThroughSleep ? "sleep" : "clock";

  it.each([10 * MINUTE, 8 * HOUR, 3 * DAY])(
    "sees a sleep of %i ms once, and the next look is on time",
    (slept) => {
      const { clock, watch } = start();
      clock.advance(1_000);
      expect(watch.look()).toEqual({ kind: "none", ms: 0 });
      clock.sleep(slept);
      expect(watch.look()).toEqual({ kind: kindOfSleep, ms: slept });
      clock.advance(1_000);
      expect(watch.look()).toEqual({ kind: "none", ms: 0 });
    },
  );

  it("a clock that is set forward, with no sleep, is a clock change and not a sleep", () => {
    const { clock, watch } = start();
    clock.advance(1_000);
    watch.look();
    clock.set("2026-12-26T09:00:00Z");
    clock.advance(1_000);
    expect(watch.look()).toEqual({ kind: "clock", ms: HOUR });
  });

  it("a clock that is set back by five minutes, with no sleep, is no sleep at all", () => {
    const { clock, watch } = start();
    clock.advance(1_000);
    watch.look();
    clock.set("2026-12-26T07:55:00Z");
    clock.advance(1_000);
    expect(watch.look()).toEqual({ kind: "none", ms: 0 });
  });

  it("a sleep of eight hours that ends with a clock set back is still seen with the running time that went by", () => {
    const { clock, watch } = start();
    clock.advance(1_000);
    watch.look();
    clock.sleep(8 * HOUR);
    clock.set("2026-12-26T14:00:00Z");
    const away = watch.look();
    // On macOS the running time shows the whole sleep. On Linux the date shows only what is left after the set-back: 6 hours, and the
    // sleep is seen with that much.
    expect(away).toEqual(
      runningThroughSleep
        ? { kind: "sleep", ms: 8 * HOUR }
        : { kind: "clock", ms: 6 * HOUR - 1_000 },
    );
  });
});
