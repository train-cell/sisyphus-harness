/** The numbers of several runs (plan §15): a sum of what the runs measured, a mean over the runs that measured a ratio, and nothing for
 * a number that no run measured. The functions are the runtime's; the spans are written as the loop writes them. */
import { metricsOf, metricsOfRuns } from "@harness/runtime";
import { describe, expect, it } from "vitest";

describe("the numbers of several runs", () => {
  it("adds up what the runs measured, and writes nothing that no run measured", () => {
    const measured = metricsOf([
      { name: "harness.turn", attributes: { turn_index: 1 } },
      { name: "harness.llm.call", attributes: { turn_index: 1, ttft_ms: 40 } },
    ]);
    const nothing = metricsOf([]);
    const both = metricsOfRuns([measured, nothing]);
    expect(both.runs).toBe(2);
    expect(both.harness_turns_total).toBe(1);
    expect(both.harness_llm_ttft_seconds?.count).toBe(1);
    expect(both.harness_llm_ttft_seconds?.sum).toBeCloseTo(0.04);
    expect([both.harness_llm_decode_tps, both.harness_tokenizer_mape_ratio]).toEqual([null, null]);
    expect(metricsOfRuns([nothing])).toMatchObject({
      runs: 1,
      harness_turns_total: null,
      harness_llm_ttft_seconds: null,
    });
  });

  it("gives the mean of a ratio over the runs that measured it, and says how many those are", () => {
    const tokens = (predicted: number, actual: number) =>
      metricsOf([
        {
          name: "harness.tokenizer.count",
          attributes: { turn_index: 1, predicted_tokens: predicted },
        },
        { name: "harness.llm.call", attributes: { turn_index: 1, prompt_tokens: actual } },
      ]);
    const off = metricsOfRuns([tokens(110, 100), metricsOf([]), tokens(70, 100)]);
    expect(off.harness_tokenizer_mape_ratio?.runs).toBe(2);
    expect(off.harness_tokenizer_mape_ratio?.mean).toBeCloseTo(0.2);
  });
});
