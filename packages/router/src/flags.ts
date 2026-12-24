/** The flag of this package (plan §4 rule 6): off until a measured benefit is proven. */
import type { ContractTypes } from "@harness/protocol";

type FeatureFlag = ContractTypes["FeatureFlag"];

export const RECIPES_FLAG = {
  flag_id: "router.recipes",
  what: "Fixed steps in place of a model where they fit: the first failure of a test program is found in its output",
} as const;

/** The value for one model: its own row, else the row for every model, else off. */
export function hasRecipes(modelId: string, rows: readonly FeatureFlag[]): boolean {
  const mine = rows.filter(({ flag_id }) => flag_id === RECIPES_FLAG.flag_id);
  const row =
    mine.find(({ model_id }) => model_id === modelId) ??
    mine.find(({ model_id }) => model_id === "*");
  return row?.value.kind === "switch" && row.value.value;
}
