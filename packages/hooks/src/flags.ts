/** The flag of this package (plan §4 rule 6). Without it no hook is read and none runs: that is the plain baseline. */
import type { ContractTypes } from "@harness/protocol";
import { HookError } from "./errors.ts";

export type FeatureFlag = ContractTypes["FeatureFlag"];

export const HOOKS_FLAG = {
  flag_id: "hooks.enabled",
  what: "Runs the hooks that the owner has approved",
} as const;

/** The value for one model: its own row, else the row for every model, else off. */
export function hooksAreOn(modelId: string, rows: readonly FeatureFlag[]): boolean {
  const mine = rows.filter((row) => row.flag_id === HOOKS_FLAG.flag_id);
  const row =
    mine.find((item) => item.model_id === modelId) ?? mine.find((item) => item.model_id === "*");
  if (row === undefined) return false;
  if (row.value.kind !== "switch") {
    throw new HookError("ERR_FLAG_VALUE", `the flag ${HOOKS_FLAG.flag_id} must be on or off`);
  }
  return row.value.value;
}

/** The flag as a row of the contract, for a surface that lists flags and for the first start. */
export function hookFlagRow(nowUtc: string): FeatureFlag {
  const off = { kind: "switch", value: false } as const;
  return {
    flag_id: HOOKS_FLAG.flag_id,
    model_id: "*",
    value: off,
    default_value: off,
    proven_benefit: false,
    times_fired_30d: 0,
    updated_at: nowUtc,
  };
}
