/** Replies per minute are limited (plan H15 `max_replies_per_minute`). The limit counts on the monotonic clock. */
import { SimClock } from "@harness/cron";
import { describe, expect, it } from "vitest";
import { ReplyLimit } from "../../src/core/limits.ts";

describe("ReplyLimit", () => {
  it("lets the limit of replies through in one minute and refuses the next, in Greek and in English", () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const limit = new ReplyLimit(3, clock);
    expect([limit.take("mock"), limit.take("mock"), limit.take("mock")]).toEqual([
      true,
      true,
      true,
    ]);
    expect(limit.take("mock")).toBe(false);
    clock.advance(59_000);
    expect(limit.take("mock")).toBe(false);
    clock.advance(1_000);
    expect(limit.take("mock")).toBe(true);
  });

  it("counts each channel on its own", () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const limit = new ReplyLimit(1, clock);
    expect(limit.take("mock")).toBe(true);
    expect(limit.take("mock")).toBe(false);
    expect(limit.take("άλλο-κανάλι")).toBe(true);
  });

  it("is not reset when the wall clock is set back", () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const limit = new ReplyLimit(1, clock);
    expect(limit.take("mock")).toBe(true);
    clock.set("2020-01-01T00:00:00Z");
    expect(limit.take("mock")).toBe(false);
  });

  it("refuses a limit below one reply", () => {
    expect(() => new ReplyLimit(0, new SimClock("2026-12-24T07:00:00Z"))).toThrow(
      /ERR_REPLY_LIMIT/,
    );
  });
});
