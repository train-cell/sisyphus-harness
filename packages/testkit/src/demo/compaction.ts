/**
 * The forced compaction (plan H6). Before it the host reads the pinned state from where it really lives:
 * the contract file, git and the list of open checks. After it the host reads the state again, and
 * compares it with what the new history holds and with the handoff file, word for word. So a compaction
 * that loses or changes something is found, and so is a state that was out of date.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ContractTypes, canonicalJson, decode, parseStrict } from "@harness/protocol";
import { message, type NeutralMessage } from "../replay/neutral.ts";

export type PinnedState = ContractTypes["PinnedSessionState"];
export type CompactionDiff = ContractTypes["CompactionDiff"];
export type Handoff = ContractTypes["CompactionHandoff"];
type PinnedField = CompactionDiff["mismatched_fields"][number];

export const PINNED_HEADER = "PINNED STATE (canonical JSON, do not change):\n";

/** The ten fields of plan H6. The type check fails when the contract gets another one. */
const FIELDS = Object.keys({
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

export interface PinSources {
  contractFile: string;
  /** Runs git in the project. */
  git: (args: string[]) => string;
  openChecks: readonly string[];
  /** What the user decided, in the user's words. */
  decisions: readonly string[];
}

/** A Greek sentence with English names in it is Greek. */
export function languageOf(text: string): "el" | "en" {
  return /\p{Script=Greek}/u.test(text) ? "el" : "en";
}

export function capturePinned(sources: PinSources): PinnedState {
  const { git } = sources;
  const contract = decode("TaskContract", parseStrict(readFileSync(sources.contractFile, "utf8")));
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const base = contract.base_revision === null ? [] : [contract.base_revision];
  const changed = [
    git(["diff", "--name-only", "-z", ...base]),
    git(["ls-files", "--others", "--exclude-standard", "-z"]),
  ].flatMap((list) => list.split("\0").filter((name) => name !== ""));
  return decode("PinnedSessionState", {
    project_id: contract.project.project_id,
    repo_root: contract.project.root,
    git_branch: branch === "HEAD" ? null : branch,
    git_head_sha: git(["rev-parse", "HEAD"]).trim(),
    active_contract: contract,
    open_acs: [...sources.openChecks],
    modified_files: [...new Set(changed)].sort(),
    key_decisions: [...sources.decisions],
    language_preference: languageOf(contract.goal),
    active_constraints: [`Αλλαγές μόνο σε: ${contract.editable_scope.join(", ")}`],
  });
}

/** Makes the new history from the pinned text and the summary. */
export type Compactor = (pinned: string, summary: string) => NeutralMessage[];

/** The pinned state goes first and stays outside the summary, which may lose things. */
export const compactHistory: Compactor = (pinned, summary) => [
  message("system", `${PINNED_HEADER}${pinned}`),
  message("assistant", summary),
];

/** The pinned text that a history holds, or null. */
export function pinnedTextIn(history: readonly NeutralMessage[]): string | null {
  const held = history.find(
    (item) => item.role === "system" && item.text.startsWith(PINNED_HEADER),
  );
  return held === undefined ? null : held.text.slice(PINNED_HEADER.length);
}

function fieldsOf(text: string | null): Record<string, unknown> {
  if (text === null) return {};
  try {
    const value: unknown = parseStrict(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    // intentionally ignored: unreadable text holds no field, so every field is reported as lost.
    return {};
  }
}

function mismatches(held: Record<string, unknown>, live: PinnedState): PinnedField[] {
  return FIELDS.filter(
    (field) => canonicalJson(held[field] ?? null) !== canonicalJson(live[field] ?? null),
  );
}

/** Compares what the compacted history holds with the live state (PostCompact of plan H6). */
export function pinnedDiff(
  history: readonly NeutralMessage[],
  live: PinnedState,
  summarizedItems: number,
): CompactionDiff {
  const held = pinnedTextIn(history);
  const mismatched = mismatches(fieldsOf(held), live);
  return decode("CompactionDiff", {
    // The fields say what is wrong. The text itself must be the same too: that is "word for word".
    all_pinned_match: mismatched.length === 0 && held === canonicalJson(live),
    mismatched_fields: mismatched,
    dropped_items: 0,
    summarized_items: summarizedItems,
  });
}

export interface HandoffInput {
  folder: string;
  sessionId: string;
  epoch: number;
  pinned: PinnedState;
  summary: string;
  createdAt: string;
}

/** Writes the one handoff of this compaction. A second write for the same number is refused. */
export function writeHandoff(input: HandoffInput): string {
  const { pinned } = input;
  const handoff = decode("CompactionHandoff", {
    handoff_id: `${input.sessionId}-handoff-${input.epoch}`,
    project_id: pinned.project_id,
    repo_root: pinned.repo_root,
    git_branch: pinned.git_branch,
    session_id: input.sessionId,
    compaction_epoch: input.epoch,
    active_contract: pinned.active_contract,
    open_acs: pinned.open_acs,
    pinned_state: pinned,
    summary_md: input.summary,
    created_at: input.createdAt,
  });
  mkdirSync(input.folder, { recursive: true });
  const name = `compaction-${input.epoch}.json`;
  const text = `${JSON.stringify(handoff, null, 2)}\n`;
  writeFileSync(join(input.folder, name), text, { encoding: "utf8", flag: "wx" });
  return name;
}

/** Every handoff in the folder. A file that is no valid handoff counts as null. */
export function readHandoffs(folder: string): Array<Handoff | null> {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .map((name) => {
      try {
        return decode("CompactionHandoff", parseStrict(readFileSync(join(folder, name), "utf8")));
      } catch {
        return null; // intentionally ignored: the caller must see that there is one, and that it is bad.
      }
    });
}
