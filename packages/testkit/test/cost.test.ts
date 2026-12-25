import { describe, expect, it } from "vitest";
import type { AgentStep } from "../src/demo/agent.ts";
import { costOf } from "../src/demo/cost.ts";
import { parseCassette } from "../src/replay/cassette.ts";
import { normalizeUsage } from "../src/replay/usage.ts";

const PRICE = {
  currency: "USD",
  input_per_mtok: 1,
  cached_input_per_mtok: 0.1,
  output_per_mtok: 4,
  as_of: "2026-01-05",
};
const openai = { dialect: "openai", prompt_tokens: 900, cached_tokens: 700, completion_tokens: 10 };
const local = { dialect: "local", prompt_tokens: 640, completion_tokens: 12 };
const anthropic = {
  dialect: "anthropic",
  input_tokens: 200,
  cache_read_input_tokens: 1000,
  cache_creation_input_tokens: 50,
  output_tokens: 10,
};

function cost(usages: Array<Record<string, unknown> | null>, price: unknown = PRICE) {
  const cassette = parseCassette({
    cassette_version: 1,
    name: "cost",
    model: { id: "m", provider: "p" },
    price: price ?? undefined,
    turns: usages.map((usage) => ({
      chunks: [],
      finish: "stop",
      ...(usage === null ? {} : { usage }),
    })),
  });
  const steps: AgentStep[] = cassette.turns.map((turn) => ({
    text: "",
    calls: [],
    finish: "stop",
    usage: turn.usage === null ? null : normalizeUsage(turn.usage),
    turnIndex: turn.index,
  }));
  return costOf(steps, cassette);
}

describe("cost of a run", () => {
  it("adds up known tokens and prices fresh, cached and output tokens apart", () => {
    expect(cost([openai, openai])).toEqual({
      input: 1800,
      fresh: 400,
      cached: 1400,
      output: 20,
      // 400 at 1, 1400 at 0.1 and 20 at 4 dollars per million tokens.
      usd: 0.00062,
      source: "dated_price_table",
    });
  });

  it("keeps the known total of a local server, and no price for the unknown split", () => {
    expect(cost([openai, local])).toEqual({
      input: 1540,
      fresh: null,
      cached: null,
      output: 22,
      usd: null,
      source: "dated_price_table",
    });
  });

  it("is unknown when one turn reported nothing", () => {
    expect(cost([openai, null])).toMatchObject({ input: null, output: null, usd: null });
  });

  it("gives no price for cache writes: the table has no rate for them", () => {
    expect(cost([anthropic])).toMatchObject({ input: 1250, fresh: 250, cached: 1000, usd: null });
  });

  it("never calls local work free", () => {
    expect(cost([openai], null)).toMatchObject({ usd: null, source: "local_unpriced" });
  });
});
