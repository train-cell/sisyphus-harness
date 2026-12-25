/** A switch as the ledger keeps it. */
import type { ContractTypes } from "@harness/protocol";

export const switchRow = (
  flag_id: string,
  value: boolean,
  model_id = "*",
): ContractTypes["FeatureFlag"] => ({
  ...{ flag_id, model_id, proven_benefit: false, times_fired_30d: 0 },
  value: { kind: "switch", value },
  default_value: { kind: "switch", value: false },
  updated_at: "2026-03-02T10:00:00.000Z",
});
