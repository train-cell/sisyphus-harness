/**
 * A clock that moves one second per call from a fixed start (plan §11.3). Two runs write the same
 * times, so the demo can compare its results exactly.
 */
import { TestkitError } from "../errors.ts";

export interface Clock {
  now(): string;
}

export function fixedClock(startUtc: string): Clock {
  let ms = Date.parse(startUtc);
  if (Number.isNaN(ms)) throw new TestkitError("ERR_DEMO_CLOCK", "the start time is not a date");
  return {
    now(): string {
      const text = new Date(ms).toISOString();
      ms += 1000;
      return text;
    },
  };
}
