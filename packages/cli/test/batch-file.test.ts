/** `run --batch FILE`: what a file of tasks says, and how one budget is shared by its tasks. */
import { describe, expect, it } from "vitest";
import { shareOf } from "../src/work/batch-budget.ts";
import { tasksIn } from "../src/work/batch-file.ts";

describe("the file of a batch", () => {
  it("has one task in each line, in plain words or as JSON, and empty lines count for nothing", () => {
    const text = [
      "\uFEFFΔιόρθωσε το a.txt",
      "",
      '  {"goal": "Γράψε το b.txt", "mode": "accept-edits", "checks": ["test -f b.txt"]}\r',
      "# no comment: a goal",
    ].join("\n");
    expect(tasksIn(text)).toMatchObject([
      { number: 1, line: 1, goal: "Διόρθωσε το a.txt" },
      { number: 2, line: 3, goal: "Γράψε το b.txt", mode: "accept-edits" },
      { number: 3, line: 4, goal: "# no comment: a goal" },
    ]);
    expect(tasksIn(text)[1]?.checks).toEqual(["test -f b.txt"]);
  });

  it("knows a task by its words: a file can grow and change its order, and equal lines are two tasks", () => {
    const keys = (text: string) => tasksIn(text).map(({ key }) => key);
    const [a = "", b = ""] = keys("a\nb");
    expect(keys("b\n\nnew\na")).toEqual([b, expect.any(String), a]);
    expect(new Set(keys("a\na\na")).size).toBe(3);
    expect(keys("a\na")[0]).toBe(a);
    expect(keys('{"goal":"a"}')).toEqual([a]);
    expect(keys('{"goal":"a","mode":"plan"}')).not.toEqual([a]);
    // The same words for another project, or for another model, are another task.
    expect(keys('{"goal":"a","project":"../b"}')).not.toEqual([a]);
    expect(keys('{"goal":"a","model":"m/n"}')).not.toEqual([a]);
  });

  it.each([
    ["\n \n", "no task"],
    ["a\n{oops", "line 2: "],
    ['{"goal":"a","budget":3}', 'not "budget"'],
    ['{"mode":"plan"}', "line 1: goal is missing"],
    ['{"goal":"a","checks":"npm test"}', "checks is a list"],
    ['{"goal":"a","checks":[]}', "checks is a list"],
    ['{"goal":"a","mode":3}', "mode is a word"],
    ['{"goal":"a","project":""}', "project is a folder"],
    ['{"goal":"a","model":7}', "model is a name"],
    ["-", "line 1: "],
    [Array.from({ length: 501 }, () => "a").join("\n"), "at most 500"],
  ])("refuses %j before anything begins", (text, why) => {
    expect(() => tasksIn(text)).toThrow(why);
  });
});

describe("one budget for all", () => {
  const whole = { max_tokens: 1_000, max_turns: 10, max_wall_ms: 60_000, max_cost_usd: 1 };
  const nothing = { used: [], held: [], ms: 0 };
  const used = { max_tokens: 400, max_turns: 3, max_cost_usd: 0.25 };

  it("one task after the other gets all that is left", () => {
    expect(shareOf(whole, nothing, 1)).toEqual(whole);
    expect(shareOf(whole, { used: [used], held: [], ms: 20_000 }, 1)).toEqual({
      ...{ max_tokens: 600, max_turns: 7, max_wall_ms: 40_000, max_cost_usd: 0.75 },
    });
  });

  it("tasks at once divide it, and what a running one may use is taken", () => {
    const first = shareOf(whole, nothing, 3);
    expect(first).toEqual({ ...whole, max_tokens: 333, max_turns: 3, max_cost_usd: 0.3333 });
    const held = first === null ? [] : [first, first];
    expect(shareOf(whole, { used: [], held, ms: 0 }, 1)).toMatchObject({ max_tokens: 334 });
    expect(shareOf(whole, { used: [], held: [whole], ms: 0 }, 1)).toBeNull();
  });

  it("ends when one limit is reached", () => {
    for (const gone of [
      { ...nothing, used: [{ ...used, max_tokens: 1_000 }] },
      { ...nothing, used: [{ ...used, max_turns: 12 }] },
      { ...nothing, used: [{ ...used, max_cost_usd: 1.01 }] },
      { ...nothing, ms: 59_500 },
    ])
      expect(shareOf(whole, gone, 1)).toBeNull();
  });

  it("no money is no reason to stop for a model without a price", () => {
    const free = { ...used, max_cost_usd: null };
    expect(shareOf(whole, { ...nothing, used: [free] }, 1)).toMatchObject({ max_cost_usd: 0 });
    expect(shareOf({ ...whole, max_cost_usd: 0 }, nothing, 1)).toMatchObject({ max_cost_usd: 0 });
  });
});
