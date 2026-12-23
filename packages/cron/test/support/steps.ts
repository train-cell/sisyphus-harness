/** Steps that the tests of the scheduler share. */
import { expect } from "vitest";
import type { Scheduler } from "../../src/scheduler.ts";
import type { Lab } from "./lab.ts";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** One look at the clock, and everything that it started has ended. */
export async function look(scheduler: Scheduler): Promise<void> {
  expect(await scheduler.tick()).toBe("working");
  await scheduler.settled();
}

/** Lets time pass in steps of a minute, as a computer that stays awake sees it. */
export async function live(
  lab: Lab,
  scheduler: Scheduler,
  minutes: number,
  step = 1,
): Promise<void> {
  for (let passed = 0; passed < minutes; passed += step) {
    lab.clock.advance(step * MINUTE);
    await look(scheduler);
  }
}
