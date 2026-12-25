import { describe, expect, test } from "vitest";
import { together } from "../../../../evals/experiments/lib/account.ts";
import type { UsedInRun } from "../../../protocol/src/index.ts";

const said = (model_id: string, flag_id: string, times: number): UsedInRun => ({
  ...{ model_id, flags: [{ flag_id, times }], parts: [], offered: [] },
});

describe("what the runs of an attempt used together", () => {
  test("counts a helper with the same model, and leaves another model out", () => {
    const runs = [said("a", "tools.deferral", 1), said("a", "tools.deferral", 2)];
    expect(together([...runs, said("b", "router.recipes", 1)])).toEqual({
      model_id: "a",
      flags: [{ flag_id: "tools.deferral", times: 3 }],
    });
  });

  test("is unknown as soon as one of them did not say it, because that one may have used a switch", () => {
    const first = said("a", "tools.deferral", 1);
    expect([together([]), together([null, first]), together([first, null])]).toEqual([
      ...[null, null, null],
    ]);
  });
});
