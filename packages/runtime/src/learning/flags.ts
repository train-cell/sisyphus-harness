/** The flags of this part (plan §4 rule 6). Without them nothing is learned from a conversation unless a person asks. */
import type { ContractTypes } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";

type FeatureFlag = ContractTypes["FeatureFlag"];

export const LEARNING_FLAGS = {
  corrections: {
    flag_id: "learning.corrections",
    what: "Makes a test and a proposal of a correction",
  },
  experience: {
    flag_id: "learning.experience",
    what: "Makes a skill draft of a hard task that worked in the end",
  },
} as const;
export type LearningFlag = keyof typeof LEARNING_FLAGS;

/** The value for one model: its own row, else the row for every model, else off. */
export function learningIsOn(
  flag: LearningFlag,
  modelId: string,
  rows: readonly FeatureFlag[],
): boolean {
  const { flag_id } = LEARNING_FLAGS[flag];
  const mine = rows.filter((row) => row.flag_id === flag_id);
  const row =
    mine.find((item) => item.model_id === modelId) ?? mine.find((item) => item.model_id === "*");
  if (row === undefined) return false;
  if (row.value.kind !== "switch") {
    throw new RuntimeError("ERR_FLAG_VALUE", `the flag ${flag_id} must be on or off`);
  }
  return row.value.value;
}

/** The flags as rows of the contract, for a surface that lists flags and for the first start. */
export function learningFlagRows(nowUtc: string): FeatureFlag[] {
  const off = { kind: "switch", value: false } as const;
  return Object.values(LEARNING_FLAGS).map(({ flag_id }) => ({
    flag_id,
    model_id: "*",
    value: off,
    default_value: off,
    proven_benefit: false,
    times_fired_30d: 0,
    updated_at: nowUtc,
  }));
}
