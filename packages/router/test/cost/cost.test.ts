import { describe, expect, it } from "vitest";
import { type CostRow, costReport } from "../../src/cost/report.ts";
import { spikeIn } from "../../src/cost/spike.ts";

const row = (more: Partial<CostRow> = {}): CostRow => ({
  ...{ taskClass: "bug_fix", isVerified: true, inputFresh: 1_000, inputCached: 3_000 },
  ...{ output: 500, wallMs: 60_000, usd: 0.1 },
  ...more,
});

describe("what finished tasks have cost", () => {
  it("counts every try and divides by the finished ones", () => {
    const rows = [row(), row({ isVerified: false, usd: 0.3 }), row({ taskClass: "feature" })];
    const { groups, all, allInUsdPerVerified } = costReport(rows, 0.5);
    expect(groups.map(({ taskClass, tries, verified }) => [taskClass, tries, verified])).toEqual([
      ["bug_fix", 2, 1],
      ["feature", 1, 1],
    ]);
    expect(groups[0]?.usdPerVerified).toBeCloseTo(0.4, 9);
    expect(groups[0]?.msPerVerified).toBe(120_000);
    expect(all.cacheShare).toBe(0.75);
    // With its part of the trials and indexes that belong to no single task.
    expect(allInUsdPerVerified).toBeCloseTo(0.5, 9);
  });

  it("has no price for a finished task when none was finished, and keeps the totals", () => {
    const { all, allInUsdPerVerified } = costReport([row({ isVerified: false })], 0);
    expect([all.usdPerVerified, all.msPerVerified, allInUsdPerVerified]).toEqual([
      null,
      null,
      null,
    ]);
    expect([all.tries, all.usd]).toEqual([1, { sum: 0.1, unknown: 0 }]);
  });

  it("does not take what is unknown for nothing", () => {
    const { all, allInUsdPerVerified } = costReport(
      [row(), row({ usd: null, inputCached: null })],
      0,
    );
    expect(all.usd).toEqual({ sum: 0.1, unknown: 1 });
    expect([all.usdPerVerified, all.cacheShare, allInUsdPerVerified]).toEqual([null, null, null]);
    expect(costReport([row()], null).allInUsdPerVerified).toBeNull();
    expect(costReport([row({ usd: 0 })], 0).all.usdPerVerified).toBe(0);
  });

  it("has no price for work of a model on this computer, and does not call it free", () => {
    const local = row({ usd: 0, isUnpriced: true });
    const { groups, all, allInUsdPerVerified } = costReport(
      [local, row({ taskClass: "feature" })],
      0,
    );
    expect([all.unpriced, all.usd]).toEqual([1, { sum: 0.1, unknown: 0 }]);
    expect(groups.map(({ unpriced, usdPerVerified }) => [unpriced, usdPerVerified])).toEqual([
      [1, null],
      [0, 0.1],
    ]);
    // A part without a price makes no cheaper average.
    expect([all.usdPerVerified, allInUsdPerVerified]).toEqual([null, null]);
  });

  it("is empty for no tasks", () => {
    const { groups, all } = costReport([], 0);
    expect([groups, all.tries, all.cacheShare]).toEqual([[], 0, null]);
  });
});

describe("a sudden rise of the cost", () => {
  const usual = Array.from({ length: 12 }, () => ({ tokens: 30_000, usd: 0.1 }));

  it("is seen against the middle of the tasks before", () => {
    expect(spikeIn(usual, { tokens: 30_000, usd: 0.31 })).toEqual({
      what: "usd",
      now: 0.31,
      usual: 0.1,
    });
    expect(spikeIn(usual, { tokens: 95_000, usd: null })).toEqual({
      ...{ what: "tokens", now: 95_000, usual: 30_000 },
    });
    expect(spikeIn(usual, { tokens: 90_000, usd: 0.3 })).toBeNull();
    // One earlier rise does not make the next one usual.
    const once = [...usual, { tokens: 9_000_000, usd: 80 }];
    expect(spikeIn(once, { tokens: 30_000, usd: 0.4 })).not.toBeNull();
  });

  it("is not seen in few or in small tasks", () => {
    expect(spikeIn(usual.slice(0, 9), { tokens: 900_000, usd: 9 })).toBeNull();
    const tiny = usual.map(() => ({ tokens: 900, usd: 0.001 }));
    expect(spikeIn(tiny, { tokens: 9_000, usd: 0.04 })).toBeNull();
  });

  it("does not count a task whose cost nobody knows", () => {
    const unknown = usual.map(({ tokens }) => ({ tokens, usd: null }));
    expect(spikeIn(unknown, { tokens: 30_000, usd: 9 })).toBeNull();
  });

  it("is seen where the usual task costs nothing", () => {
    const free = usual.map(({ tokens }) => ({ tokens, usd: 0 }));
    expect(spikeIn(free, { tokens: 30_000, usd: 0.06 })?.what).toBe("usd");
  });
});
