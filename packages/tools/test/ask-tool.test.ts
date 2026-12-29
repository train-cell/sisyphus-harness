/**
 * The words of the tool `ask` by themselves: what the model is offered, what it hears, and what a wrong call says. stands in: a desk at which the
 * test decides whether somebody answers. The real one is in packages/cli/test/own-ask.test.ts.
 */
import { describe, expect, it } from "vitest";
import { toolSearchTool } from "../src/core/tool-search.ts";
import { type AskDesk, askTool, MOST_ASKS } from "../src/own/ask.ts";
import { type ActContext, type CallContext, limitsOf } from "../src/tool.ts";

const context = { signal: new AbortController().signal } as unknown as CallContext;
const CALL = { question: "Ποια βάση;", choices: ["SQLite", "PostgreSQL"] };

const deskOf = (answer: Awaited<ReturnType<AskDesk["ask"]>>) => {
  const asked: unknown[] = [];
  // stands in: the person, who is somewhere else in a real run and answers when they like.
  const desk: AskDesk = {
    ask: async (question) => {
      asked.push(question);
      return answer;
    },
  };
  return { asked, tool: askTool(desk) };
};
type Made = ReturnType<typeof deskOf>["tool"];

async function said(tool: Made, values: { readonly [name: string]: string | string[] } = CALL) {
  const asks = await tool.asks(values, context);
  const action = await tool.prepare(values, context, asks);
  return { asks, summary: action.summary, ...(await action.run(context as ActContext)) };
}

describe("a question of the model", () => {
  it("needs no right, changes nothing, and stands in the record with its words", async () => {
    const { tool, asked } = deskOf("answered");
    const { asks, summary } = await said(tool);
    expect([asks, tool.changes]).toEqual([[], false]);
    expect(summary).toBe("ask the user: Ποια βάση;");
    expect(asked).toEqual([CALL]);
  });

  it("is answered by a message that follows, and the model hears what a number means and that it is no permission", async () => {
    const { ok, text } = await said(deskOf("answered").tool);
    expect(ok).toBe(true);
    expect(text).toContain("Their message follows");
    expect(text).toContain("1. SQLite\n2. PostgreSQL");
    expect(text).toMatch(/number alone/);
    expect(text).toMatch(/no permission/);
  });

  it("without choices speaks of no number", async () => {
    const { text } = await said(deskOf("answered").tool, { question: "Πώς να το πω;" });
    expect(text).not.toMatch(/number/);
  });

  it("that nobody answers is no failure, and the model goes on by its own judgement", async () => {
    const { ok, text } = await said(deskOf("nobody").tool);
    expect(ok).toBe(true);
    expect(text).toMatch(/^Nobody has answered/);
    expect(text).toMatch(/say at the end what you have assumed/);
  });

  it("goes to the person at most a few times in one run", async () => {
    const { tool, asked } = deskOf("answered");
    for (let at = 0; at < MOST_ASKS; at += 1) await said(tool);
    const { ok, code, text } = await said(tool);
    expect([ok, code]).toEqual([false, "ERR_ASKED_ENOUGH"]);
    expect(text).toMatch(/your own judgement/);
    expect(asked).toHaveLength(MOST_ASKS);
  });

  it("that nobody could see, because words of the person waited, counts for none", async () => {
    const { tool, asked } = deskOf("earlier");
    for (let at = 0; at <= MOST_ASKS; at += 1) {
      const { ok, text } = await said(tool);
      expect(ok).toBe(true);
      expect(text).toMatch(/had written before/);
      expect(text).not.toMatch(/number/);
    }
    expect(asked).toHaveLength(MOST_ASKS + 1);
  });

  it("comes from the model and not from a script, which could not read the answer", async () => {
    const { tool, asked } = deskOf("answered");
    const script = { ...context, reader: "script" } as CallContext;
    await expect(tool.prepare(CALL, script, [])).rejects.toThrow(/a script cannot read the answer/);
    expect(asked).toEqual([]);
  });

  it("waits as long when it is called through tool_search", () => {
    const { tool } = deskOf("answered");
    const through = toolSearchTool(null as never, true, 16_384);
    expect(limitsOf(through).timeoutMs).toBeGreaterThan(limitsOf(tool).timeoutMs);
  });

  it.each([
    ["an empty question", { question: "  " }, /question is empty/],
    ["an empty choice", { ...CALL, choices: ["α", " "] }, /choice is empty/],
    ["the same choice twice", { ...CALL, choices: ["α", " α "] }, /same choice twice/],
    ["one choice", { ...CALL, choices: ["α"] }, /two choices or more/],
  ])("with %s goes back to the model before anybody is asked", async (_name, values, why) => {
    const { tool, asked } = deskOf("answered");
    await expect(said(tool, values)).rejects.toThrow(why);
    expect(asked).toEqual([]);
  });

  it("comes to the person without signs that act in a terminal or that nobody sees", async () => {
    const { tool, asked } = deskOf("answered");
    await said(tool, { question: "α\u001b]0;evil\u0007\u202eβ", choices: ["1\nx", "2\u200b"] });
    expect(asked).toEqual([{ question: "α]0;evilβ", choices: ["1 x", "2"] }]);
  });
});
