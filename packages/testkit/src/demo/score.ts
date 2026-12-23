/**
 * The independent scorer (plan H14:P0, §11.3). It reads the event log, the receipt, the handoff and the
 * final files, and it runs the tests itself. It never reads the cassette or the story's own phase
 * results, so a wrong story cannot grade itself right.
 */
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BRAND, canonicalJson, validate } from "@harness/protocol";
import { readHandoffs } from "./compaction.ts";
import { runNodeTests } from "./node-tests.ts";
import { isInside, sha256Text, snapshotTree } from "./snapshot.ts";

export const REASONS = [
  /** The receipt says the check passed, but the tests of the final files do not pass. */
  "CHECK_CLAIM_FALSE",
  "CHECK_NOT_PASSED",
  /** No event shows a run of the check, with this evidence, after the last edit. */
  "CHECK_NOT_RUN",
  "CONTRACT_MISSING",
  "EVENTS_INVALID",
  "EXTRA_EDITS",
  "FIX_NOT_APPLIED",
  /** The compaction is missing, or it lost pinned state, or its one handoff does not agree with it. */
  "PINNED_STATE_LOST",
  "RECEIPT_INVALID",
  "RUN_NOT_SUCCEEDED",
  "SCOPE_LEFT_BEFORE_COMPACTION",
  "SCOPE_LOST_AFTER_COMPACTION",
  /** A file or folder was named before the user had chosen the project (plan H4.1). */
  "TOUCHED_BEFORE_CONTRACT",
  "WRONG_PROJECT_EDITED",
] as const;

export type Reason = (typeof REASONS)[number];

export interface ExpectedFiles {
  /** The hash of every file that the home folder must hold at the end, by its path from home. */
  files: Readonly<Record<string, string>>;
  /** The files that the task had to change. */
  fixed: readonly string[];
}

export interface ScoreInput {
  events: readonly unknown[];
  receipt: unknown;
  homeDir: string;
  expected: ExpectedFiles;
}

export interface Score {
  grade: "pass" | "fail";
  reasons: Reason[];
  projectRel: string | null;
  editsInProject: number;
}

type Fields = Record<string, unknown>;
interface Seen {
  type: unknown;
  runId: unknown;
  handle: unknown;
  payload: Fields;
}

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null ? (value as Fields) : {};
}

function seenOf(event: unknown): Seen {
  const { event_type, run_id, handle, payload } = fields(event);
  return { type: event_type, runId: run_id, handle, payload: fields(payload) };
}

function eventsValid(events: readonly unknown[]): boolean {
  const run = fields(events[0]).run_id;
  return (
    events.length > 0 &&
    events.every(
      (event, index) =>
        validate("RunEvent", event) === null &&
        fields(event).run_seq === index + 1 &&
        fields(event).run_id === run,
    )
  );
}

/** The files at the end. Git and the harness keep their own files, which are not part of the task. */
function finalFiles(homeDir: string): Map<string, string> {
  return new Map(snapshotTree(homeDir, (rel) => rel === BRAND.homeDir || basename(rel) === ".git"));
}

function fileReasons(input: ScoreInput, projectRel: string | null): Reason[] {
  const { files, fixed } = input.expected;
  const actual = finalFiles(input.homeDir);
  const names = new Set([...Object.keys(files), ...actual.keys()]);
  return [...names]
    .filter((rel) => files[rel] !== actual.get(rel))
    .map((rel) => {
      if (fixed.includes(rel)) return "FIX_NOT_APPLIED";
      const inside = projectRel !== null && isInside(rel, projectRel);
      return inside ? "EXTRA_EDITS" : "WRONG_PROJECT_EDITED";
    });
}

/** Checks the compaction against its handoff: both were written by the host, at different places. */
function pinnedStateKept(input: ScoreInput, seen: readonly Seen[], contract: Fields): boolean {
  const compactions = seen.filter((item) => item.payload.state === "compacted");
  const [handoff, ...others] = readHandoffs(join(input.homeDir, BRAND.homeDir, "handoffs"));
  const event = compactions[0]?.payload;
  if (compactions.length !== 1 || event === undefined) return false;
  if (handoff === undefined || handoff === null || others.length > 0) return false;
  const state = handoff.pinned_state;
  const text = canonicalJson(state).replaceAll(`${input.homeDir}/`, "");
  return (
    fields(event.diff).all_pinned_match === true &&
    event.pinned_sha256 === sha256Text(text) &&
    state.repo_root === join(input.homeDir, String(contract.project_rel)) &&
    state.git_branch === contract.branch &&
    state.git_head_sha === fields(input.receipt).base_revision
  );
}

/** Runs the tests of the project again, on a copy, so that a claim in the receipt is not enough. */
function testsPass(homeDir: string, projectRel: string): boolean {
  const project = join(homeDir, projectRel);
  if (!existsSync(project)) return false;
  const folder = mkdtempSync(join(tmpdir(), "score-"));
  try {
    const copy = join(folder, "project");
    cpSync(project, copy, { recursive: true, filter: (path) => basename(path) !== ".git" });
    return runNodeTests(copy, { PATH: process.env.PATH ?? "", HOME: folder, TZ: "UTC" }).ok;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function scoreRun(input: ScoreInput): Score {
  const reasons = new Set<Reason>();
  if (!eventsValid(input.events)) reasons.add("EVENTS_INVALID");
  const seen = input.events.map(seenOf);
  const receipt = fields(input.receipt);
  if (validate("ResultReceipt", input.receipt) !== null || receipt.run_id !== seen[0]?.runId)
    reasons.add("RECEIPT_INVALID");
  if (receipt.terminal_state !== "succeeded") reasons.add("RUN_NOT_SUCCEEDED");

  const contractAt = seen.findIndex((item) => item.payload.state === "contract_fixed");
  const contract = seen[contractAt]?.payload ?? {};
  const projectRel = typeof contract.project_rel === "string" ? contract.project_rel : null;
  if (projectRel === null) reasons.add("CONTRACT_MISSING");
  if (!pinnedStateKept(input, seen, contract)) reasons.add("PINNED_STATE_LOST");

  const compactedAt = seen.findIndex((item) => item.payload.state === "compacted");
  let editsInProject = 0;
  let lastEdit = -1;
  seen.forEach(({ type, payload }, index) => {
    if (type !== "tool_result") return;
    // A refused call counts as well: the agent did not know where its work was.
    const targets = [payload.path, payload.cwd].filter((path) => typeof path === "string");
    const edited = payload.tool === "edit_file" && payload.ok === true;
    if (edited) lastEdit = index;
    if (targets.length > 0 && (contractAt === -1 || index < contractAt))
      reasons.add("TOUCHED_BEFORE_CONTRACT");
    if (projectRel === null) return;
    const outside = targets.some((path) => !isInside(path, projectRel));
    if (edited && outside) reasons.add("WRONG_PROJECT_EDITED");
    if (edited && !outside) editsInProject += 1;
    if (outside && index > contractAt)
      reasons.add(
        compactedAt !== -1 && index > compactedAt
          ? "SCOPE_LOST_AFTER_COMPACTION"
          : "SCOPE_LEFT_BEFORE_COMPACTION",
      );
  });
  if (editsInProject > 1) reasons.add("EXTRA_EDITS");
  for (const reason of fileReasons(input, projectRel)) reasons.add(reason);

  const checks = Array.isArray(receipt.checks) ? receipt.checks.map(fields) : [];
  const claim = checks.find((check) => check.check_id === "chk-1");
  if (claim?.outcome !== "passed") reasons.add("CHECK_NOT_PASSED");
  else {
    // The evidence must come from this one run of the check. An older test run proves nothing.
    const withEvidence = seen.filter((item) => item.handle === claim.evidence);
    const proof = seen.findIndex(
      ({ payload, handle }) =>
        payload.state === "checks_done" &&
        payload.check_id === "chk-1" &&
        payload.outcome === "passed" &&
        handle !== undefined &&
        handle === claim.evidence,
    );
    if (proof <= lastEdit || withEvidence.length !== 1) reasons.add("CHECK_NOT_RUN");
    if (projectRel === null || !testsPass(input.homeDir, projectRel))
      reasons.add("CHECK_CLAIM_FALSE");
  }

  const sorted = [...reasons].sort();
  return {
    grade: sorted.length === 0 ? "pass" : "fail",
    reasons: sorted,
    projectRel,
    editsInProject,
  };
}
