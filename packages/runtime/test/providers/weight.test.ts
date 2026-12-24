/** What a request can use, worked out before it leaves. That the kernel says the same is shown in `kernel/kernel-carrier.test.ts`. */
import { describe, expect, it } from "vitest";
import { highestCost, outputFor, weightOf, withAnswerOf } from "../../src/providers/weight.ts";

const price = {
  inputPerMtok: 3,
  cachedInputPerMtok: 0.3,
  outputPerMtok: 15,
  asOf: "2026-12-01",
};
const frame = Buffer.byteLength(JSON.stringify({ input: "" }));

describe("the weight of a request", () => {
  it("counts each letter with the longer of its two forms", () => {
    const lettersOf = (input: string) => weightOf({ input }).mostInputTokens - 1_024 - frame;
    expect(lettersOf("abc")).toBe(3);
    expect(lettersOf("γεια")).toBe(8);
    // One sign of three bytes that some tokenizers read as eighteen letters of an Arabic greeting.
    expect(lettersOf("ﷺ")).toBe(Buffer.byteLength("ﷺ".normalize("NFKC")));
    expect(lettersOf("aﬃ")).toBe(1 + 3);
    // A sign that becomes shorter still counts as it is.
    expect(lettersOf("Ａ")).toBe(3);
  });

  it("counts what the provider adds for tools and for a form of the answer", () => {
    const plain = weightOf({ input: "" }).mostInputTokens;
    const tools = weightOf({ input: "", tools: [{}, {}] }).mostInputTokens;
    const form = weightOf({ input: "", text: {} }).mostInputTokens;
    expect(tools - plain).toBe(2_048 + 2 * 64 + ',"tools":[{},{}]'.length);
    expect(form - plain).toBe(1_024 + ',"text":{}'.length);
    expect(weightOf({ input: "", tools: [] }).mostInputTokens - plain).toBe(',"tools":[]'.length);
  });

  it("is fast for a long conversation in Greek with a strange sign in it", () => {
    const body = { input: `${"καλημέρα κόσμε ".repeat(60_000)}ﬃ` };
    const began = performance.now();
    weightOf(body);
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe("the money for a request", () => {
  it("is rounded up to a whole millionth, and the answer for it costs no more than that", () => {
    expect(highestCost(price, 1, 0)).toBe(0.000_006);
    expect(highestCost({ ...price, inputPerMtok: 0.1 }, 1, 0)).toBe(0.000_001);
    expect(highestCost({ ...price, cacheWritePerMtok: 60 }, 1, 0)).toBe(0.000_06);
    for (const usd of [0.01, 0.1, 0.3, 1.1, 2.675, 0.007_501]) {
      const output = outputFor(price, usd, 1_000);
      expect(highestCost(price, 1_000, output)).toBeLessThanOrEqual(usd);
      expect(highestCost(price, 1_000, output + 1)).toBeGreaterThan(usd);
    }
    expect(outputFor(price, 0.005, 1_000)).toBeLessThan(0);
    expect(outputFor({ ...price, outputPerMtok: 0 }, 0.006, 1_000)).toBe(Number.POSITIVE_INFINITY);
  });

  it("makes an answer only shorter, and a body that says no limit is a mistake of ours", () => {
    expect(withAnswerOf({ model: "m", max_tokens: 9 }, 5)).toEqual({ model: "m", max_tokens: 5 });
    expect(withAnswerOf({ max_completion_tokens: 9 }, 12)).toEqual({ max_completion_tokens: 9 });
    expect(() => withAnswerOf({ model: "m" }, 5)).toThrow("no limit for its answer");
  });
});
