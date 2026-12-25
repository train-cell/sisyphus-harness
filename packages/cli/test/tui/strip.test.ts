/** The lines around the conversation: where, with what, what now, and what is left of the budget (plan §14, H13). */
import { describe, expect, it } from "vitest";
import { cells } from "../../src/show/look.ts";
import { activityLine, budgetLine, headLine, short } from "../../src/tui/strip.ts";
import { plainOf, themeOf } from "../../src/tui/theme.ts";

const WIDTHS = [20, 40, 60, 80, 120];
const at = (width: number, colors: "none" | "full" = "none") => themeOf({ width, colors });

describe("the first line", () => {
  const place = {
    project: "έργο με πολύ μεγάλο όνομα 漢字",
    branch: "δοκιμή/νέα",
    mode: "ask" as const,
    model: "local-11434/qwen3-coder",
    isLocal: true,
    isBackground: false,
  };

  it.each(WIDTHS)("fits %i columns and always names the project and the mode", (width) => {
    for (const colors of ["none", "full"] as const) {
      const line = plainOf(headLine(place, at(width, colors)));
      expect(cells(line)).toBeLessThanOrEqual(width);
      expect(line).toContain("έργο");
      expect(line).toContain("ask");
    }
  });

  it("says in words whether the model is on this computer", () => {
    expect(headLine(place, at(120))).toContain("on this computer");
    expect(headLine({ ...place, isLocal: false }, at(120))).toContain("NOT on this computer");
    expect(headLine({ ...place, model: null }, at(120))).toContain("no model");
  });
});

describe("the budget line", () => {
  const caps = { max_tokens: 1_000_000, max_turns: 60, max_wall_ms: 2_700_000, max_cost_usd: 1 };
  const spent = { turns: 3, tokens: 12_345, cost: 0.02, isCostKnown: true, isCounted: true };
  const given = { spent, caps, elapsedMs: 125_000, isLocal: false, context: null };

  it("has what is used and what is left of each limit", () => {
    const line = budgetLine(given, at(120));
    expect(line).toContain("12.3k tokens, 988k left");
    expect(line).toContain("$0.02, $0.98 left");
    expect(line).toContain("turn 3 of 60");
    expect(line).toContain("2 min 5 s of 45 min");
  });

  it("says that a number is a guess when the server has not counted", () => {
    const guessed = { ...given, spent: { ...spent, isCounted: false } };
    expect(budgetLine(guessed, at(120))).toContain("about 12.3k tokens, 988k left");
    expect(budgetLine(guessed, at(40))).toContain("~12.3k/1M tok");
    expect(budgetLine(given, at(120))).not.toContain("about");
  });

  it("does not write a small cost as zero", () => {
    const small = { ...given, spent: { ...spent, cost: 0.0042 }, isLocal: false };
    expect(budgetLine(small, at(120))).toContain("$0.0042, $0.9958 left");
  });

  it("never calls an unknown cost zero, and a local model has no price", () => {
    const unknown = { ...given, spent: { ...spent, isCostKnown: false } };
    expect(budgetLine(unknown, at(120))).toContain("cost unknown");
    expect(budgetLine({ ...given, isLocal: true }, at(120))).toContain("no price");
    expect(budgetLine({ ...given, isLocal: true }, at(120))).not.toContain("$");
  });

  it("says how full the context is, when it is known", () => {
    const context = { used: 32_000, window: 128_000 };
    expect(budgetLine({ ...given, context }, at(120))).toContain("context 25%");
    expect(budgetLine({ ...given, context: { used: null, window: 1 } }, at(120))).not.toContain(
      "context",
    );
  });

  it.each(WIDTHS)("fits %i columns, and the tokens are the last to go", (width) => {
    const line = budgetLine({ ...given, context: { used: 1, window: 2 } }, at(width));
    expect(cells(line)).toBeLessThanOrEqual(width);
    expect(line).toContain("12.3k");
  });
});

describe("the line of what happens now", () => {
  const given = { activity: "npm test -- δοκιμή", elapsedMs: 61_000, frame: 0, isStill: false };

  it.each(WIDTHS)("fits %i columns", (width) => {
    const line = plainOf(activityLine({ ...given, how: "here" }, at(width, "full")));
    expect(cells(line)).toBeLessThanOrEqual(width);
    expect(line).toContain("npm");
  });

  it("says whether leaving would stop the run", () => {
    expect(activityLine({ ...given, how: "here" }, at(120))).toContain("Esc stops it");
    expect(activityLine({ ...given, how: "background" }, at(120))).toContain("in the background");
    expect(activityLine({ ...given, how: "stopping" }, at(120))).toContain("stopping");
  });

  it("moves, and stands still for whoever wants no motion", () => {
    const signs = [0, 1, 2, 3].map(
      (frame) => activityLine({ ...given, frame, how: "here" }, at(80))[0],
    );
    expect(new Set(signs).size).toBe(4);
    const still = [0, 1].map((frame) =>
      activityLine({ ...given, frame, isStill: true, how: "here" }, at(80)),
    );
    expect(still[0]).toBe(still[1]);
  });
});

it("short numbers keep three digits", () => {
  expect([0, 999, 1_000, 12_345, 987_655, 1_234_567].map(short)).toEqual([
    "0",
    "999",
    "1k",
    "12.3k",
    "988k",
    "1.23M",
  ]);
});
