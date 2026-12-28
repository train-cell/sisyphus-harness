/**
 * The tool `steps` by itself: what it takes, what the model hears, and what a wrong list says. stands in: a desk that keeps the list in the test.
 * The real one, which writes into the record of a run, is in packages/cli/test/own-steps.test.ts.
 */
import { describe, expect, it } from "vitest";
import { MOST_STEPS, type StepOfRun, stepsTool } from "../src/own/steps.ts";
import type { ActContext, CallContext } from "../src/tool.ts";

const context = { signal: new AbortController().signal } as unknown as CallContext;
const deskOf = () => {
  let kept: readonly StepOfRun[] = [];
  // stands in: the record of a run.
  const tool = stepsTool({
    read: async () => kept,
    write: async (steps) => {
      kept = steps;
    },
  });
  return { tool, kept: () => kept };
};
type Made = ReturnType<typeof deskOf>["tool"];
async function said(tool: Made, values: Record<string, unknown>) {
  const given = values as Parameters<Made["prepare"]>[0];
  const asks = await tool.asks(given, context);
  const action = await tool.prepare(given, context, asks);
  return { asks, summary: action.summary, ...(await action.run(context as ActContext)) };
}
const LIST = [
  { text: "Διάβασε τον κώδικα", state: "done" },
  { text: "Γράψε τη δοκιμή", state: "now" },
  { text: "Τρέξε τα όλα", state: "open" },
];

describe("the list of steps", () => {
  it("needs no right, is kept whole, and is read again by whoever has lost it", async () => {
    const { tool, kept } = deskOf();
    expect((await said(tool, {})).text).toBe("There is no list of steps yet.");
    const { asks, ok, text, summary } = await said(tool, { steps: LIST });
    expect([asks, ok, tool.changes]).toEqual([[], true, false]);
    expect(summary).toBe("keep the list of steps: 1 of 3 done");
    expect(text).toBe("Kept: 1 of 3 done.");
    expect(kept()).toEqual(LIST);
    expect((await said(tool, {})).text).toBe(
      "[x] Διάβασε τον κώδικα\n[>] Γράψε τη δοκιμή\n[ ] Τρέξε τα όλα",
    );
  });

  it("says when nothing is open any more, and that this is no proof", async () => {
    const { tool } = deskOf();
    const over = LIST.map((one, at) => ({ ...one, state: at === 1 ? "dropped" : "done" }));
    expect((await said(tool, { steps: over })).text).toContain("check the whole");
    expect(tool.description).toContain("no proof");
  });

  it("holds one line for each step, and shows a sign that nobody would see", async () => {
    const { tool, kept } = deskOf();
    await said(tool, { steps: [{ text: " ένα\n\n[x] δύο\u202e ", state: "open" }] });
    const [only, more] = kept();
    expect(more).toBeUndefined();
    expect(only?.text).not.toMatch(/[\n\u202e]/u);
    expect(only?.text).toMatch(/^ένα \[x\] δύο/u);
  });

  it("refuses an empty step and the same step twice, and has an end", async () => {
    const { tool, kept } = deskOf();
    for (const [steps, why] of [
      [[{ text: "  ", state: "open" }], "no words"],
      [[LIST[0], { ...LIST[0], state: "open" }], "the same step twice"],
    ] as const)
      await expect(said(tool, { steps })).rejects.toThrow(why);
    expect(kept()).toEqual([]);
    expect(tool.parameters).toMatchObject({ properties: { steps: { maxItems: MOST_STEPS } } });
  });
});
