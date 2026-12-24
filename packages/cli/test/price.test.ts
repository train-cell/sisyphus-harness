/** What a model costs, from the words of the owner in `config/models.json`. */
import { describe, expect, it } from "vitest";
import { modelsIn } from "../src/models/settings.ts";
import { chooseModel } from "../src/work/provider.ts";

const file = (dialect: string) =>
  modelsIn(
    JSON.stringify({
      providers: [
        {
          ...{ id: "work", dialect, base_url: "https://models.example/v1", secret: "work-key" },
          models: [
            {
              id: "big-model",
              price: {
                ...{ input_per_mtok: 4, cached_input_per_mtok: 0.4, output_per_mtok: 20 },
                as_of: "2026-12-01",
              },
            },
          ],
        },
      ],
    }),
  );

describe("the price of a model", () => {
  it("counts what is written into the cache, which costs more than other input", () => {
    for (const dialect of ["anthropic", "openai"]) {
      const { price } = chooseModel(file(dialect), "work/big-model").info;
      // Five minutes in the cache of Anthropic cost a quarter more, and no request asks for an hour.
      expect(price).toMatchObject({ inputPerMtok: 4, cacheWritePerMtok: 5, outputPerMtok: 20 });
    }
  });
});
