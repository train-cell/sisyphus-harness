/** What several runs of one task have used together (plan §8.5): nothing is counted twice, and what is unknown never becomes zero. */
import { describe, expect, it } from "vitest";
import { totalUse } from "../../src/index.ts";

type Use = Parameters<typeof totalUse>[0][number];
const use = (read: number | null, cost: number | null, source?: Use["cost_source"]): Use => ({
  ...{ input_uncached_tokens: read, input_cached_tokens: 0, output_tokens: 10, cost_usd: cost },
  ...(source === undefined ? {} : { cost_source: source }),
});

describe("the sum of several runs", () => {
  it("adds tokens and money", () => {
    const all = [use(100, 0.25, "dated_price_table"), use(50, 0.5, "dated_price_table")];
    expect(totalUse(all)).toMatchObject({
      ...{ input_uncached_tokens: 150, output_tokens: 20, cost_usd: 0.75 },
      cost_source: "dated_price_table",
    });
  });

  it("has no price when every model works on this computer", () => {
    const all = [use(100, null, "local_unpriced"), use(50, null, "local_unpriced")];
    expect(totalUse(all)).toMatchObject({ cost_usd: null, cost_source: "local_unpriced" });
  });

  it("is what the priced ones cost when others work on this computer, in every order", () => {
    const here = use(100, null, "local_unpriced");
    const away = use(50, 0.5, "dated_price_table");
    for (const all of [
      [here, away],
      [away, here],
    ])
      expect(totalUse(all)).toMatchObject({
        ...{ input_uncached_tokens: 150, cost_usd: 0.5, cost_source: "dated_price_table" },
      });
  });

  it("is unknown as soon as one of them is", () => {
    const all = [use(100, 0.25, "dated_price_table"), use(null, null, "dated_price_table")];
    expect(totalUse(all)).toMatchObject({ input_uncached_tokens: null, cost_usd: null });
  });

  it("is nothing for nobody", () => {
    expect(totalUse([])).toMatchObject({ input_uncached_tokens: 0, output_tokens: 0 });
  });
});
