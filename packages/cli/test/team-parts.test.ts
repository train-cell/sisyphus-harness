/** The small rules of the command line about several agents, without a kernel. */
import type { Errand } from "@harness/orchestrator";
import type { ContractTypes } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { lookOf } from "../src/show/look.ts";
import { boardLine, secondLookText } from "../src/show/team.ts";
import { changedBy, misfitOfErrand, requestsOfErrand } from "../src/team/guard.ts";
import { endedOf } from "../src/team/hands.ts";
import { agentsFor, bestOf, placesAt } from "../src/team/room-for.ts";
import { inTurn } from "../src/team/sitting.ts";
import type { Asked } from "../src/work/approver.ts";

type Receipt = ContractTypes["ResultReceipt"];

describe("a change of a hook for an agent", () => {
  const first = {
    ...{ run_id: "run-1", role: "worker", title: "τα κείμενα", goal: "γράψε" },
    ...{ scope: ["docs", "src/Κώδικας.ts"], done: ["npm test"] },
  };

  it.each<[string, object]>([
    ["nothing", {}],
    ["fewer places", { scope: ["docs"] }],
    ["a place inside", { scope: ["docs/guide/x.md"] }],
    [
      "the same place in another spelling",
      { scope: ["DOCS/x", "src/Κώδικας.ts".normalize("NFD")] },
    ],
    ["more words", { goal: "γράψε, και σύντομα" }],
    ["one more check", { done: ["npm test", "npm run lint"] }],
  ])("may be %s", (_what, change) => {
    expect(misfitOfErrand(first, { ...first, ...change })).toBeNull();
  });

  it.each<[string, object, string]>([
    ["another place", { scope: ["src/other.ts"] }, "was not to change src/other.ts"],
    ["the whole project", { scope: ["."] }, "was not to change ."],
    ["a way out", { scope: ["docs/../src"] }, "no place in the project"],
    ["an absolute place", { scope: ["/etc"] }, "no place in the project"],
    ["no place at all", { scope: [] }, "Refuse it instead"],
    ["a place that is no text", { scope: [7] }, "lists of texts"],
    ["no check", { done: [] }, "npm test cannot be taken away"],
    ["no goal", { goal: "  " }, "needs a goal"],
    ["another role", { role: "planner" }, "stay as they are"],
    ["another title", { title: "άλλος" }, "stay as they are"],
    ["a new word", { mode: "accept_edits" }, "has no mode"],
  ])("may not be %s", (_what, change, why) => {
    expect(misfitOfErrand(first, { ...first, ...change })).toContain(why);
  });

  it("may not give a place to an agent that was to change nothing", () => {
    const reader = { ...first, scope: [] };
    expect(misfitOfErrand(reader, reader)).toBeNull();
    expect(misfitOfErrand(reader, { ...reader, scope: ["docs"] })).toContain("not to change docs");
  });

  it("may not name the run of another agent, whose places would count then", () => {
    const errand: Errand = {
      ...{ run_id: "run-1", role: "worker", title: "τα κείμενα", goal: "γράψε", folder: "/x" },
      ...{ scope: ["docs"], done: [], session_id: null, tools: [] },
    };
    const own = { ...first, scope: ["docs/x"] };
    expect(changedBy(errand, own)).toMatchObject({ run_id: "run-1", scope: ["docs/x"] });
    expect(changedBy(errand, { ...own, run_id: "run-2", scope: ["src"] })).toEqual({
      refusal: "a hook has named the run of another agent",
    });
  });

  it("is looked at by the kernel as what the agent would do", () => {
    const asks = (scope: string[]) => requestsOfErrand({ arguments: { ...first, scope } } as never);
    expect(asks(["docs"])).toEqual([
      { permission: "fs_write", tool_class: "edit", paths: ["docs"] },
    ]);
    expect(asks([])).toEqual([{ permission: "fs_read", tool_class: "read", paths: ["."] }]);
  });
});

describe("how many work at once", () => {
  const speed = (one: number | null, ...more: [number, number | null][]) => ({
    tokens_per_second: one,
    at_once: more.map(([requests, tokens_per_second]) => ({ requests, tokens_per_second })),
  });

  it("is where the model gives the most words in all, as it was measured", () => {
    expect(bestOf(speed(40, [2, 30], [4, 20]))).toBe(4);
    expect(bestOf(speed(40, [2, 30], [4, 10]))).toBe(2);
    expect(bestOf(speed(40, [2, 18], [4, 9]))).toBe(1);
    expect(bestOf(speed(40, [16, 30]))).toBe(4);
    expect(bestOf(speed(40))).toBe(1);
    expect(bestOf(speed(null, [2, null]))).toBe(1);
  });

  it.each<[string, boolean, object, number]>([
    ["is far away", false, {}, 4],
    ["was never measured", true, { newest: null, reason: "not_measured" }, 1],
    ["was measured in another version", true, { reason: "another_version" }, 1],
    ["has a damaged measurement", true, { reason: "damaged" }, 1],
    ["was measured", true, { reason: "fits" }, 2],
  ])("follows the measurement when the model %s", async (_what, isLocal, answer, places) => {
    const newest = { receipt: { speed: speed(40, [2, 30], [4, 10]) } };
    const asks: unknown[] = [];
    const system = {
      call: async (method: string, params: unknown) => {
        asks.push([method, params]);
        return { newest, ...answer };
      },
    } as unknown as Parameters<typeof placesAt>[0];
    const model = {
      ...{ isLocal, provider: { id: "here" }, info: { id: "small" } },
      facts: { version: "v1", quantization: "Q4" },
    } as unknown as Parameters<typeof placesAt>[1];
    expect(await placesAt(system, model)).toBe(places);
    const params = { provider_id: "here", model_id: "small", version: "v1", quantization: "Q4" };
    expect(asks).toEqual(isLocal ? [["ability.level", params]] : []);
  });

  it("is two agents for each place at the model, and never more than four", () => {
    expect([1, 2, 4].map(agentsFor)).toEqual([2, 4, 4]);
  });
});

describe("one person for several agents", () => {
  const asked = (reason: string) => ({ question: { reason }, kept: null }) as unknown as Asked;
  const never = new AbortController().signal;

  it("hears one question after the other, each with the name of its agent", async () => {
    const heard: string[] = [];
    const answers: ((yes: boolean) => void)[] = [];
    const shared = inTurn({
      ask: (words, _signal, { question }) => {
        heard.push(`${words} | ${question.reason}`);
        return new Promise((answer) => answers.push(answer));
      },
    });
    const one = shared?.of("το ένα").ask("write a", never, asked("δεν το λέει κανόνας"));
    const two = shared?.of("το δύο").ask("write b", never, asked("κι αυτό"));
    await new Promise((next) => setTimeout(next, 5));
    expect(heard).toEqual(["το ένα\nwrite a | το ένα: δεν το λέει κανόνας"]);
    answers[0]?.(true);
    expect(await one).toBe(true);
    await new Promise((next) => setTimeout(next, 5));
    expect(heard).toHaveLength(2);
    answers[1]?.(false);
    expect(await two).toBe(false);
  });

  it("is not asked for an agent that has ended while it waited, and a broken question stops nobody", async () => {
    let times = 0;
    const shared = inTurn({
      ask: async () => {
        times += 1;
        if (times === 1) throw new Error("η οθόνη έκλεισε");
        return true;
      },
    });
    const first = shared?.ask("α", never, asked(""));
    const gone = shared?.of("β").ask("β", AbortSignal.abort(), asked(""));
    const last = shared?.of("γ").ask("γ", never, asked(""));
    await expect(first).rejects.toThrow("η οθόνη έκλεισε");
    expect([await gone, await last, times]).toEqual([null, true, 2]);
  });

  it("is nobody when there is nobody", () => {
    expect(inTurn(null)).toBeNull();
  });
});

describe("the end of the run of an agent", () => {
  const receipt = (terminal_state: Receipt["terminal_state"], state_reason?: string, checks = []) =>
    ({
      ...{ terminal_state, checks },
      ...(state_reason === undefined ? {} : { state_reason }),
    }) as unknown as Receipt;

  it("says whether its work counts, whether somebody can try again, and whether the task is over", () => {
    const end = (given: Receipt) => {
      const { outcome, why, over } = endedOf(given, "α", "session-1");
      return [outcome, why, over?.terminal ?? null, over?.reason ?? null];
    };
    expect(end(receipt("succeeded"))).toEqual(["done", null, null, null]);
    expect(end(receipt("failed", "no_progress"))).toEqual(["failed", "no_progress", null, null]);
    expect(end(receipt("failed", "effect_unknown"))).toEqual([
      ...["uncertain", "effect_unknown", null, null],
    ]);
    // Of turns each agent has its own. Tokens, money and time are of the whole task.
    expect(end(receipt("budget_exhausted", "turn_limit"))).toEqual([
      ...["failed", "turn_limit", null, null],
    ]);
    for (const reason of ["token_limit", "cost_limit", "time_limit", "deadline", "budget_limit"])
      expect(end(receipt("budget_exhausted", reason))).toEqual([
        ...["failed", reason, "budget_exhausted", reason],
      ]);
    expect(end(receipt("cancelled", "user_cancelled"))).toEqual([
      ...["failed", "user_cancelled", "cancelled", "user_cancelled"],
    ]);
  });

  it("has the words of the check that failed, for whoever tries it again", () => {
    const checks = [
      { check_id: "a", outcome: "passed", detail: "εντάξει" },
      { check_id: "b", outcome: "failed", detail: "exit 1: λείπει ένας τόνος" },
    ];
    expect(endedOf(receipt("failed", "check_failed", checks as never), "", "s").why).toBe(
      "a check has failed. exit 1: λείπει ένας τόνος",
    );
  });
});

describe("what a person reads", () => {
  it("is a line for what matters on the board, and none for the rest", () => {
    const lines = [
      { change: "take", card: "docs" },
      { change: "accept", card: "docs", commit: "abc" },
      { change: "accept", card: "docs", commit: null },
      { change: "return", card: "docs", why: "δεν πέρασε" },
      { change: "give_up", card: "docs", why: "δύο φορές" },
      { change: "uncertain", card: "docs", why: "κόπηκε" },
      { change: "note", card: "docs", text: "άλλαξα\u001b[31m το API" },
      { change: "alone", why: "δεν χωρίζεται" },
      { change: "step", key: "plan" },
    ].map((payload) => boardLine(payload));
    expect(lines.map((line) => `${line?.tone} ${line?.text}`)).toEqual([
      "quiet docs is worked on",
      "good docs is done, and its work is taken",
      "warn docs is done, and it has changed nothing",
      "warn docs goes back: δεν πέρασε",
      "warn nobody tries docs again: δύο φορές",
      "warn nobody knows how docs has ended: κόπηκε",
      expect.not.stringContaining("\u001b"),
      "warn one agent does the rest: δεν χωρίζεται",
      "quiet a plan is made",
    ]);
    for (const change of ["card", "begin", "hand_in", "step_end", "way"])
      expect(boardLine({ change })).toBeNull();
    expect(boardLine({ change: "step", key: "s-1" })).toBeNull();
  });

  it("is a second look with its findings, and never with signs that a terminal obeys", () => {
    const look = lookOf({ stdout: {}, env: {} } as Parameters<typeof lookOf>[0], true);
    const seen = { run_id: "run-1", reasons: [], problem: null };
    expect(secondLookText({ ...seen, is_good: true, findings: [] }, look)).toContain(
      "found nothing wrong",
    );
    const found = secondLookText({ ...seen, is_good: false, findings: ["α\u001b[2J"] }, look);
    expect(found).toContain("- α");
    expect(found).not.toContain("\u001b[2J");
    const none = { ...seen, is_good: null, findings: [], problem: "κανείς" };
    expect(secondLookText(none, look)).toContain("nobody has judged the change: κανείς");
  });
});
