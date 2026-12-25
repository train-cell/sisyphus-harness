import { describe, expect, it } from "vitest";
import { cook, type Recipe, retiresBecause } from "../../src/recipes/recipe.ts";

type State = { readonly n: number };
// stands in: one of the recipes, the smallest that can go wrong at each step. The ones of the product have tests of their own.
const recipe = (
  more: Partial<Recipe<number, State, number>> = {},
): Recipe<number, State, number> => ({
  ...{ id: "double", version: 1, mostMs: 1_000 },
  begin: (n) => (Number.isInteger(n) ? { n } : "it is no whole number"),
  steps: [{ name: "double it", take: ({ n }) => ({ n: n * 2 }) }],
  end: ({ n }) => (n < 1_000 ? { output: n } : { why: "it is too large to be right" }),
  ...more,
});
const calm = new AbortController().signal;

describe("a recipe", () => {
  it("does its steps and gives what came out", async () => {
    expect(await cook(recipe(), 21, calm)).toEqual({ isDone: true, output: 42 });
  });

  it("gives the work back at the step that did not find what it expects", async () => {
    const steps = [{ name: "look", take: () => "nothing is there" }];
    const back = (at: string, why: string) => ({ isDone: false, at, why });
    expect(await cook(recipe(), 1.5, calm)).toEqual(back("begin", "it is no whole number"));
    expect(await cook(recipe({ steps }), 1, calm)).toEqual(back("look", "nothing is there"));
    expect(await cook(recipe(), 900, calm)).toEqual(back("end", "it is too large to be right"));
  });

  it("that breaks is no error of the task", async () => {
    const take = () => {
      throw new Error("a mistake in the recipe");
    };
    const result = await cook(recipe({ steps: [{ name: "break", take }] }), 1, calm);
    expect(result).toEqual({ isDone: false, at: "break", why: "a mistake in the recipe" });
  });

  it("ends when its time is over", async () => {
    const take = (_state: State, signal: AbortSignal) =>
      new Promise<State>((_done, fail) => {
        signal.addEventListener("abort", () => fail(signal.reason), { once: true });
      });
    const result = await cook(recipe({ mostMs: 20, steps: [{ name: "wait", take }] }), 1, calm);
    expect(result).toEqual({ isDone: false, at: "wait", why: "it took longer than 20 ms" });
  });

  it("ends with the run, and that is not its own answer", async () => {
    const stop = new AbortController();
    stop.abort(new Error("cancelled"));
    await expect(cook(recipe(), 1, stop.signal)).rejects.toThrow("cancelled");
  });

  it("has a bounded number of steps", async () => {
    const steps = Array.from({ length: 21 }, (_, at) => ({ name: `${at}`, take: (s: State) => s }));
    await expect(cook(recipe({ steps }), 1, calm)).rejects.toThrow("more than 20 steps");
  });

  it("goes out of use when it fails or costs more than it saves, and not before it was tried", () => {
    const record = { uses: 40, failures: 3, savedUsd: 1, upkeepUsd: 0.2 };
    expect(retiresBecause(record)).toBeNull();
    expect(retiresBecause({ ...record, failures: 21 })).toBe("it failed 21 of 40 times");
    expect(retiresBecause({ ...record, upkeepUsd: 2 })).toBe(
      "it costs $2.00 to keep and has saved $1.00",
    );
    expect(retiresBecause({ ...record, uses: 19, failures: 19 })).toBeNull();
  });
});
