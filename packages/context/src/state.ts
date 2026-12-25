/** The state that survives everything (plan H6): the ten fields of `PinnedSessionState`, and how two of them are compared. */
import { type ContractTypes, canonicalJson } from "@harness/protocol";

export type PinnedState = ContractTypes["PinnedSessionState"];
export type PinnedField = ContractTypes["PinnedField"];
export type ContextLanguage = ContractTypes["LanguagePreference"];

/** The ten fields. The type check fails when the contract gets another one. */
export const PINNED_FIELDS = Object.keys({
  project_id: 0,
  repo_root: 0,
  git_branch: 0,
  git_head_sha: 0,
  active_contract: 0,
  open_acs: 0,
  modified_files: 0,
  key_decisions: 0,
  language_preference: 0,
  active_constraints: 0,
} satisfies Record<PinnedField, 0>) as PinnedField[];

/** The fields that are not the same, word for word. A field that is missing on one side is not the same as null. */
export function differences(
  held: Readonly<Record<string, unknown>>,
  live: Readonly<Record<string, unknown>>,
): PinnedField[] {
  const text = (value: unknown) => (value === undefined ? "absent" : canonicalJson(value));
  return PINNED_FIELDS.filter((field) => text(held[field]) !== text(live[field]));
}
