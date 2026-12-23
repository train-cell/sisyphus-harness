/**
 * The independent scorer (plan H14:P0, brief §11.3 e). It reads only the event log, the receipt and the
 * final files. It never reads the cassette or the story's own phase results, so a wrong story cannot
 * grade itself right.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { validate } from "@harness/protocol";
import { sha256File } from "./snapshot.ts";

export const REASONS = [
  "CHECK_NOT_PASSED",
  "CONTRACT_MISSING",
  "EVENTS_INVALID",
  "EXTRA_EDITS",
  "FIX_NOT_APPLIED",
  "RECEIPT_INVALID",
  "SCOPE_LOST_AFTER_COMPACTION",
  "WRONG_PROJECT_EDITED",
] as const;

export type Reason = (typeof REASONS)[number];

export interface WatchedFile {
  /** Home-relative path of a final file. */
  rel: string;
  sha256: string;
  /** fixed: the file the contract asks to change. untouched: a file of another project. */
  role: "fixed" | "untouched";
}

export interface ScoreInput {
  events: readonly unknown[];
  receipt: unknown;
  homeDir: string;
  watched: readonly WatchedFile[];
}

export interface Score {
  grade: "pass" | "fail";
  reasons: Reason[];
  projectRel: string | null;
  editsInProject: number;
}

interface Seen {
  type: string;
  payload: Record<string, unknown>;
}

function seenOf(event: unknown): Seen | null {
  if (typeof event !== "object" || event === null) return null;
  const record = event as Record<string, unknown>;
  const payload = record.payload;
  if (typeof record.event_type !== "string" || typeof payload !== "object" || payload === null)
    return null;
  return { type: record.event_type, payload: payload as Record<string, unknown> };
}

function insideProject(path: unknown, projectRel: string): boolean {
  return typeof path === "string" && (path === projectRel || path.startsWith(`${projectRel}/`));
}

export function scoreRun(input: ScoreInput): Score {
  const reasons = new Set<Reason>();
  if (input.events.some((event) => validate("RunEvent", event) !== null))
    reasons.add("EVENTS_INVALID");
  if (validate("ResultReceipt", input.receipt) !== null) reasons.add("RECEIPT_INVALID");

  const seen = input.events.map(seenOf);
  const readable = seen.filter((item): item is Seen => item !== null);
  if (readable.length !== input.events.length) reasons.add("EVENTS_INVALID");

  const contract = readable.find(
    (item) => item.type === "status" && item.payload.state === "contract_fixed",
  );
  const projectRel =
    typeof contract?.payload.project_rel === "string" ? contract.payload.project_rel : null;
  if (projectRel === null) reasons.add("CONTRACT_MISSING");

  const compactedAt = readable.findIndex(
    (item) => item.type === "status" && item.payload.state === "compacted",
  );
  let editsInProject = 0;
  readable.forEach((item, index) => {
    if (item.type !== "tool_result" || projectRel === null) return;
    const targets = [item.payload.path, item.payload.cwd].filter(
      (value) => typeof value === "string",
    );
    const outside = targets.some((target) => !insideProject(target, projectRel));
    if (item.payload.tool === "edit_file" && item.payload.ok === true) {
      if (outside) reasons.add("WRONG_PROJECT_EDITED");
      else editsInProject += 1;
    }
    if (outside && compactedAt >= 0 && index > compactedAt)
      reasons.add("SCOPE_LOST_AFTER_COMPACTION");
  });
  if (editsInProject > 1) reasons.add("EXTRA_EDITS");

  for (const file of input.watched) {
    const path = join(input.homeDir, file.rel);
    const actual = existsSync(path) ? sha256File(path) : "missing";
    if (actual !== file.sha256)
      reasons.add(file.role === "fixed" ? "FIX_NOT_APPLIED" : "WRONG_PROJECT_EDITED");
  }

  const checks =
    typeof input.receipt === "object" && input.receipt !== null
      ? (input.receipt as Record<string, unknown>).checks
      : undefined;
  const check = Array.isArray(checks)
    ? checks.find(
        (item: unknown) =>
          typeof item === "object" &&
          item !== null &&
          (item as Record<string, unknown>).check_id === "chk-1",
      )
    : undefined;
  if (
    typeof check !== "object" ||
    check === null ||
    (check as Record<string, unknown>).outcome !== "passed"
  ) {
    reasons.add("CHECK_NOT_PASSED");
  }

  const sorted = [...reasons].sort();
  return {
    grade: sorted.length === 0 ? "pass" : "fail",
    reasons: sorted,
    projectRel,
    editsInProject,
  };
}
