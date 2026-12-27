/**
 * What a change of the harness is, in the words of the person: its short name, its state, its reason, its part, what it should bring, and what
 * a yes to it leads to. The terminal and the Studio in the browser both say it with this file (plan §4 rule 6), so nothing here may need the
 * rest of the command line.
 */
import { type AnyChange, isDamaged } from "@harness/bff/wire";
import type { ContractTypes, Proposal, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import type { Language } from "./language.ts";
import type { Words } from "./words.ts";

type Status = ContractTypes["CandidateStatus"];

export const idOf = (one: AnyChange): string =>
  isDamaged(one) ? one.candidate_id : one.candidate.candidate_id;

/** As a person types it: without the word that every ID of the engine begins with. */
export const shortChange = (id: string): string =>
  id.replace(/^cand-(?=[0-9a-f]{32}$)/, "").slice(0, 16);

const SIGNS: Readonly<Record<Status, string>> = {
  staged: "·",
  evaluating: "·",
  awaiting_approval: "?",
  approved: "·",
  shadow: "·",
  canary: "·",
  promoted: "✓",
  rejected: "✗",
  undecided: "-",
  rolled_back: "-",
};
export const stateText = (status: Status, words: Words): string =>
  `${SIGNS[status]} ${words.states[status]}`;

/** What a change does, in the words of whoever proposed it, without line breaks and hidden signs. */
export const whatOf = (one: AnyChange, words: Words): string =>
  isDamaged(one) ? words.damagedOf(one.artifact_id) : oneLine(one.contract.change, 400);

function partName(one: AnyChange, words: Words): string {
  if (isDamaged(one)) return one.artifact_id;
  const { artifact_id, artifact_type } = one.candidate;
  return `${words.kinds[artifact_type] ?? artifact_type.replaceAll("_", " ")}, ${artifact_id}`;
}

/** What a change does, for which reason and to which part. A damaged one tells only its part. */
export const aboutOf = (one: AnyChange, words: Words): (readonly [string, string])[] => [
  [words.what, whatOf(one, words)],
  ...(isDamaged(one) ? [] : [[words.why, oneLine(one.contract.weakness, 400)] as const]),
  [words.part, partName(one, words)],
];

/** What it is expected to bring. */
export function expectedOf(one: Proposal, language: Language, words: Words): string[] {
  const { contract, economics } = one;
  const saving = economics.expected_saving_30d_tokens;
  return [
    ...(contract.expected_fixes.length > 0 ? [words.fixes(contract.expected_fixes.length)] : []),
    ...(saving === null || saving === undefined || saving <= 0
      ? []
      : [words.saves(saving.toLocaleString(language === "el" ? "el-GR" : "en-US"))]),
  ];
}

/** The states that a change does not leave any more. */
export const ENDED: readonly Status[] = ["rejected", "undecided", "rolled_back"];

/** What a person can take back. */
export const CAN_GO: readonly Status[] = [
  "staged",
  "evaluating",
  "awaiting_approval",
  "approved",
  "shadow",
  "canary",
  "promoted",
];

/** The codes that the record keeps when the person gives no reason, for a no and for taking a change back. */
export const OWNER_NO = "OWNER_NO";
export const OWNER_UNDO = "OWNER_UNDO";

/** What comes after a yes. */
export function afterYes(story: RolloutStory, words: Words): string {
  if (story.artifact_type === "core_code") return words.mergeIt(story.candidate_id);
  return story.status === "promoted" ? words.inUseNow : words.goesOn;
}
