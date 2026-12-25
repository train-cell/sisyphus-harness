/** The switch for the real recorder (plan §9.2, §4). Without it no program that looks at the screen is started. */
import type { ContractTypes } from "@harness/protocol";

type FeatureFlag = ContractTypes["FeatureFlag"];

export const RECORD_FLAG = {
  flag_id: "record.screen",
  what: "Lets the person show a workflow on the screen, with a sign that is always visible",
} as const;

/** The screen belongs to no model, so only the row for every model counts. */
export const screenMayBeRecorded = (rows: readonly FeatureFlag[]): boolean =>
  rows.some(
    ({ flag_id, model_id, value }) =>
      flag_id === RECORD_FLAG.flag_id &&
      model_id === "*" &&
      value.kind === "switch" &&
      value.value === true,
  );
