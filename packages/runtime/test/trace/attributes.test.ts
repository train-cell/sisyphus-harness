/** The attributes that are worked out from what was measured (plan §15): what nobody measured is null, and no word of a stranger goes in. */
import { describe, expect, it } from "vitest";
import { type CallFacts, callAttributes, languageMix } from "../../src/trace/attributes.ts";

const facts = (given: Partial<CallFacts> = {}): CallFacts => ({
  ...{ providerId: "p", modelId: "m", timing: undefined, counts: null },
  ...{ finish: null, predictedInput: null },
  ...given,
});
const counts = (inputTotal: number | null, output: number | null) =>
  ({ inputTotal, inputCached: null, output }) as CallFacts["counts"];

describe("an attempt", () => {
  it("of which nobody measured anything has null everywhere, and never zero", () => {
    expect(callAttributes(facts())).toEqual({
      ...{ provider_id: "p", model_id: "m", ttft_ms: null, decode_tps: null },
      ...{ prompt_tokens: null, cached_tokens: null, completion_tokens: null },
      ...{ finish_reason: null, drift_pct: null },
    });
  });

  it("has the time to its first piece, and its speed from the first piece to the last one", () => {
    const timing = { startedMs: 1_000, firstMs: 1_250, lastMs: 3_250, pieces: 41 };
    expect(callAttributes(facts({ timing, counts: counts(900, 80) }))).toMatchObject({
      ...{ ttft_ms: 250, decode_tps: 40, prompt_tokens: 900, completion_tokens: 80 },
    });
    // One piece has a beginning and no length, so it has no speed.
    const one = { ...timing, lastMs: 1_250, pieces: 1 };
    expect(callAttributes(facts({ timing: one, counts: counts(900, 80) })).decode_tps).toBeNull();
  });

  it.each([
    [1_100, 1_000, 10],
    [950, 1_000, -5],
    [1_100, null, null],
    [1_100, 0, null],
    [null, 1_000, null],
  ])("predicted at %s and reported at %s drifts by %s percent", (predictedInput, real, drift) => {
    const given = facts({ predictedInput, counts: counts(real, 1) });
    expect(callAttributes(given).drift_pct).toBe(drift);
  });

  it.each([
    ["stop", "stop"],
    ["tool_use", "tool_use"],
    // The words of `/v1/responses` (as the testkit replays them), and
    // the ends that the harness itself writes when it stops a run.
    ["completed", "completed"],
    ["incomplete", "incomplete"],
    ["failed", "failed"],
    ["max_output_tokens", "max_output_tokens"],
    ["max_messages", "max_messages"],
    ["steered", "steered"],
    ["reasoning_deadline_exceeded", "reasoning_deadline_exceeded"],
    ["Η απάντηση κόπηκε στο /srv/μυστικό.txt", "other"],
    ["x".repeat(100_000), "other"],
    ["", "other"],
  ])("keeps only a word that its dialect knows: %.40s", (finish, kept) => {
    expect(callAttributes(facts({ finish })).finish_reason).toBe(kept);
  });
});

it.each([
  ["Διόρθωσε το test", "el=0.71,la=0.29"],
  ["Διόρθωσε", "el=1.00,la=0.00"],
  ["fix it", "el=0.00,la=1.00"],
  ["123 — 🙂", null],
  ["", null],
])("the languages of a goal are shares of its letters: %s", (goal, mix) => {
  expect(languageMix(goal)).toBe(mix);
});
