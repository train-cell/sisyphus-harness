import { describe, expect, it } from "vitest";
import { type Cassette, parseCassette, type UsageSpec } from "../src/replay/cassette.ts";
import { normalizeUsage, piUsage, wireUsage } from "../src/replay/usage.ts";

function spec(value: Record<string, unknown>): UsageSpec {
  const cassette: Cassette = parseCassette({
    cassette_version: 1,
    name: "u",
    model: { id: "m", provider: "p" },
    turns: [{ chunks: [], finish: "stop", usage: value }],
  });
  const usage = cassette.turns[0]?.usage;
  if (!usage) throw new Error("no usage in the test cassette");
  return usage;
}

describe("usage in four dialects", () => {
  it("reads OpenAI cached prompt tokens: fresh is the rest of the prompt", () => {
    const counts = normalizeUsage(
      spec({
        dialect: "openai",
        prompt_tokens: 1200,
        completion_tokens: 85,
        cached_tokens: 1000,
        reasoning_tokens: 7,
      }),
    );
    expect(counts).toEqual({
      inputTotal: 1200,
      inputCached: 1000,
      inputFresh: 200,
      inputUncached: null,
      cacheWrite: null,
      output: 85,
      reasoning: 7,
    });
  });

  it("reads Anthropic cache fields: input_tokens excludes the cache, the total adds it back", () => {
    const counts = normalizeUsage(
      spec({
        dialect: "anthropic",
        input_tokens: 200,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 50,
        output_tokens: 90,
      }),
    );
    expect(counts).toEqual({
      inputTotal: 1250,
      inputCached: 1000,
      inputFresh: 250,
      inputUncached: 200,
      cacheWrite: 50,
      output: 90,
      reasoning: null,
    });
  });

  it.each([
    ["cache_read_input_tokens", { inputCached: null, inputFresh: 250, inputTotal: null }],
    ["cache_creation_input_tokens", { cacheWrite: null, inputFresh: null, inputTotal: null }],
  ])(
    "keeps an Anthropic number unknown when %s is missing, and never makes it 0",
    (missing, expected) => {
      const all: Record<string, unknown> = {
        dialect: "anthropic",
        input_tokens: 200,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 50,
        output_tokens: 90,
      };
      delete all[missing];
      expect(normalizeUsage(spec(all))).toMatchObject({
        ...expected,
        inputUncached: 200,
        output: 90,
      });
    },
  );

  it("reads Gemini cached content and adds thoughts to the output", () => {
    const counts = normalizeUsage(
      spec({
        dialect: "gemini",
        promptTokenCount: 1500,
        cachedContentTokenCount: 1200,
        candidatesTokenCount: 60,
        thoughtsTokenCount: 15,
      }),
    );
    expect(counts).toEqual({
      inputTotal: 1500,
      inputCached: 1200,
      inputFresh: 300,
      inputUncached: null,
      cacheWrite: null,
      output: 75,
      reasoning: 15,
    });
  });

  it("keeps cache numbers unknown for a local server that does not report them", () => {
    const counts = normalizeUsage(
      spec({ dialect: "local", prompt_tokens: 640, completion_tokens: 12 }),
    );
    expect(counts).toEqual({
      inputTotal: 640,
      inputCached: null,
      inputFresh: null,
      inputUncached: null,
      cacheWrite: null,
      output: 12,
      reasoning: null,
    });
  });

  it("maps to the pi usage shape: input excludes cache reads and writes, totals add up", () => {
    const usage = piUsage(
      normalizeUsage(
        spec({
          dialect: "openai",
          prompt_tokens: 1200,
          completion_tokens: 85,
          cached_tokens: 1000,
        }),
      ),
    );
    expect(usage.input).toBe(200);
    expect(usage.cacheRead).toBe(1000);
    expect(usage.cacheWrite).toBe(0);
    expect(usage.output).toBe(85);
    expect(usage.totalTokens).toBe(1285);
  });

  it("writes unknown counts as absent fields, never as zero", () => {
    const wire = wireUsage(
      "openai",
      normalizeUsage(spec({ dialect: "local", prompt_tokens: 640, completion_tokens: 12 })),
    );
    expect(wire).toEqual({ prompt_tokens: 640, completion_tokens: 12, total_tokens: 652 });
  });

  it("round-trips an Anthropic usage through the Anthropic wire shape", () => {
    const original = normalizeUsage(
      spec({
        dialect: "anthropic",
        input_tokens: 200,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 50,
        output_tokens: 90,
      }),
    );
    const wire = wireUsage("anthropic", original);
    expect(wire).toEqual({
      input_tokens: 200,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
      output_tokens: 90,
    });
  });
});
