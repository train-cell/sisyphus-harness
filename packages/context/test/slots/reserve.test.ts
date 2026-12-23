/** The room of the window: its order, and nothing essential is ever left out without a word (plan 7.3, H6). */
import { describe, expect, it } from "vitest";
import type { TokenCounter } from "../../src/counting/counter.ts";
import {
  NoRoomError,
  type ReserveInput,
  Room,
  reserve,
  SLOT_ORDER,
  type SlotBudgets,
  type SlotItem,
} from "../../src/slots/reserve.ts";

/** One token for each word, and one more as the bound. */
const words: TokenCounter = {
  count: async (text) => {
    const tokens = text.split(" ").length;
    return {
      available: true,
      count: {
        tokens,
        method: "estimated",
        upper_bound: tokens + 1,
        error_margin_pct: 10,
        profile_id: "words",
      },
    };
  },
};
const text = (tokens: number) => Array.from({ length: tokens - 1 }, () => "λέξη").join(" ");
const item = (
  id: string,
  slot: SlotItem["slot"],
  tokens: number,
  essential = false,
  rank = 0,
): SlotItem => ({
  id,
  slot,
  text: text(tokens),
  essential,
  rank,
});
const budgets: SlotBudgets = {
  system: 200,
  working: 200,
  output_reserve: 300,
  procedural: 100,
  skills: 100,
  history: 1_000,
};
const items = [
  item("evidence-low", "history", 150, false, 1),
  item("evidence-high", "history", 150, false, 9),
  item("skill", "skills", 60),
  item("rule: ποτέ χωρίς τεστ", "procedural", 90, true),
  item("task", "working", 100, true),
  item("policy", "system", 150, true),
];
const input = (extra: Partial<ReserveInput> = {}): ReserveInput => ({
  window: 1_000,
  budgets,
  items,
  counter: words,
  ...extra,
});
const refusal = async (given: ReserveInput): Promise<NoRoomError> => {
  const error = await reserve(given).then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof NoRoomError)) throw new Error(`expected a refusal, got ${String(error)}`);
  return error;
};

describe("the room of a session", () => {
  it("goes to rules, task, answer, how-to rules and then evidence by rank", async () => {
    expect(SLOT_ORDER.slice(0, 4)).toEqual(["system", "working", "output_reserve", "procedural"]);
    const found = await reserve(input());
    expect(found.included.map(({ id }) => id)).toEqual([
      "policy",
      "task",
      "rule: ποτέ χωρίς τεστ",
      "skill",
      "evidence-high",
      "evidence-low",
    ]);
    expect(found.usage).toEqual({
      system: 150,
      working: 100,
      output_reserve: 300,
      procedural: 90,
      skills: 60,
      history: 300,
    });
    expect(found.left).toBe(0);
    expect(found.omitted).toEqual([]);
  });

  it("shrinks from the end: evidence goes first, and what is left out is named", async () => {
    const found = await reserve(input({ window: 860 }));
    expect(found.omitted).toEqual([{ id: "evidence-low", slot: "history", tokens: 150 }]);
    const less = await reserve(input({ window: 690 }));
    expect(less.omitted.map(({ id }) => id)).toEqual(
      ["skill", "evidence-high", "evidence-low"].filter((id) =>
        less.included.every((kept) => kept.id !== id),
      ),
    );
    expect(less.included.map(({ id }) => id)).toContain("rule: ποτέ χωρίς τεστ");
  });

  it("never drops something essential: the error says what, and what can be done", async () => {
    const error = await refusal(input({ window: 600 }));
    expect(error).toMatchObject({
      code: "ERR_CONTEXT_ESSENTIAL",
      item: "rule: ποτέ χωρίς τεστ",
      slot: "procedural",
    });
    expect(error.choices).toEqual([
      { choice: "narrow_task" },
      { choice: "larger_context", tokens: 640 },
    ]);
    // Exactly at the edge it fits.
    expect((await reserve(input({ window: 640 }))).left).toBe(0);
    const answer = await refusal(input({ window: 400 }));
    expect(answer).toMatchObject({ item: "output_reserve", slot: "output_reserve" });
    expect((await refusal(input({ window: 100 }))).item).toBe("policy");
  });

  it("asks for a larger part when only the part is full", async () => {
    const more = item("rule: νέος", "procedural", 40, true);
    const error = await refusal(input({ window: 10_000, items: [...items, more] }));
    expect(error.item).toBe("rule: νέος");
    expect(error.choices).toEqual([
      { choice: "narrow_task" },
      { choice: "larger_slot", slot: "procedural", tokens: 130 },
    ]);
  });

  it("shows for 300, 500, 600 and 700 tokens of how-to rules what each leaves out", async () => {
    const rules = [250, 200, 120, 100].map((tokens, at) =>
      item(`rule-${at}`, "procedural", tokens, false, 9 - at),
    );
    const left = new Map<number, string[]>();
    for (const procedural of [300, 500, 600, 700]) {
      const found = await reserve(
        input({ window: 4_000, budgets: { ...budgets, procedural }, items: rules }),
      );
      left.set(
        procedural,
        found.omitted.map(({ id }) => id),
      );
    }
    expect(Object.fromEntries(left)).toEqual({
      300: ["rule-1", "rule-2", "rule-3"],
      500: ["rule-2", "rule-3"],
      600: ["rule-3"],
      700: [],
    });
  });

  it("is not reserved with a number that nobody knows", async () => {
    const counter: TokenCounter = {
      count: async () => ({ available: false, reason: "ERR_CONNECTION_LOST" }),
    };
    await expect(reserve(input({ counter }))).rejects.toMatchObject({
      code: "ERR_COUNT_UNAVAILABLE",
    });
  });
});

describe("the room while the session runs", () => {
  it("only fills up, keeps the room of the answer, and says when it is time to compact", async () => {
    const room = new Room(await reserve(input({ window: 2_000 })));
    const policy = {
      trigger_ratio: 0.75,
      template_id: "handoff-1",
      procedural_allowance_tokens: 600,
    };
    expect(room.used).toBe(1_000);
    room.grow(499);
    expect(room.shouldCompact(policy)).toBe(false);
    room.grow(1);
    expect(room.shouldCompact(policy)).toBe(true);
    expect(room.usage).toMatchObject({ history: 800, output_reserve: 300 });
    room.grow(500);
    expect(() => room.grow(1)).toThrow(/compact/);
    expect(room.used).toBe(2_000);
  });
});
