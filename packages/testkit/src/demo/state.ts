/**
 * The pinned session state (plan H6). Before a compaction the host writes it as canonical JSON, pins it
 * as the first message, and checks after the compaction that it is still there, word for word.
 */
import { canonicalJson } from "@harness/protocol";
import type { TaskContract } from "./contract.ts";
import { sha256Text } from "./snapshot.ts";

export const PINNED_HEADER = "PINNED STATE (canonical JSON, do not change):\n";

export interface PinnedState {
  contract_revision: number;
  project: { rel: string; display_name: string; branch: string };
  base_revision: string | null;
  goal: string;
  editable_scope: string[];
  caps: TaskContract["caps"];
  acceptance_checks: Array<{ check_id: string; target: string; required: boolean }>;
}

export function pinnedStateOf(
  contract: TaskContract,
  projectRel: string,
  branch: string,
): PinnedState {
  return {
    contract_revision: contract.contract_revision,
    project: { rel: projectRel, display_name: contract.project.display_name, branch },
    base_revision: contract.base_revision,
    goal: contract.goal,
    editable_scope: [...contract.editable_scope],
    caps: contract.caps,
    acceptance_checks: contract.acceptance_checks.map((check) => ({
      check_id: check.check_id,
      target: check.target,
      required: check.required,
    })),
  };
}

export function pinnedText(state: PinnedState): string {
  return canonicalJson(state);
}

export function pinnedSha256(text: string): string {
  return sha256Text(text);
}
