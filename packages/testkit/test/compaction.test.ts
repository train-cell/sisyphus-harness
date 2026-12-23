import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, validate } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  capturePinned,
  compactHistory,
  languageOf,
  PINNED_HEADER,
  type PinnedState,
  pinnedDiff,
  readHandoffs,
  writeHandoff,
} from "../src/demo/compaction.ts";
import { buildContract } from "../src/demo/contract.ts";
import { message } from "../src/replay/neutral.ts";
import { createSyntheticWorld, type SyntheticWorld } from "../src/world/world.ts";

let world: SyntheticWorld;
let folder = "";
let pinned: PinnedState;

function git(args: string[]): string {
  const cwd = world.projects.workNotes.root;
  return execFileSync("git", args, { cwd, env: world.env, encoding: "utf8" });
}

function capture(goal = "Διόρθωσε το pagination στο notes-api."): PinnedState {
  const contractFile = join(folder, "contract.json");
  const contract = buildContract({
    runId: "run-1",
    sessionId: "session-1",
    projectId: "proj-1",
    displayName: "work/notes-api",
    root: world.projects.workNotes.root,
    baseRevision: git(["rev-parse", "main"]).trim(),
    goal,
  });
  writeFileSync(contractFile, canonicalJson(contract));
  return capturePinned({ contractFile, git, openChecks: ["chk-1"], decisions: ["Το work."] });
}

beforeEach(async () => {
  world = await createSyntheticWorld();
  folder = mkdtempSync(join(tmpdir(), "compaction-test-"));
  pinned = capture();
});

afterEach(async () => {
  await world.cleanup();
  rmSync(folder, { recursive: true, force: true });
});

describe("the pinned state comes from where it lives", () => {
  it("fits the contract of plan H6 and holds the Greek goal", () => {
    expect(validate("PinnedSessionState", pinned)).toBeNull();
    expect(pinned).toMatchObject({
      git_branch: "fix/pagination-bug",
      modified_files: [],
      open_acs: ["chk-1"],
      key_decisions: ["Το work."],
      language_preference: "el",
      active_constraints: ["Αλλαγές μόνο σε: src/paginate.js, test/paginate.test.js"],
      active_contract: { goal: "Διόρθωσε το pagination στο notes-api." },
    });
  });

  it("follows git: changed and new files, another branch, no branch", () => {
    writeFileSync(join(world.projects.workNotes.root, "src/paginate.js"), "// α\n");
    writeFileSync(join(world.projects.workNotes.root, "νέο.md"), "α\n");
    git(["checkout", "-q", "-b", "other"]);
    expect(capture()).toMatchObject({
      git_branch: "other",
      modified_files: ["src/paginate.js", "νέο.md"],
    });
    git(["checkout", "-q", "--detach"]);
    expect(capture().git_branch).toBeNull();
  });

  it.each([
    ["Διόρθωσε το bug.", "el"],
    ["Fix the bug.", "en"],
    ["Τρέξε npm test in work/notes-api please", "el"],
  ])("answers %s in %s", (text, language) => {
    expect(languageOf(text)).toBe(language);
  });
});

describe("the check after a compaction", () => {
  it("passes for a history that holds the pinned text word for word", () => {
    const history = compactHistory(canonicalJson(pinned), "Σύνοψη.");
    expect(pinnedDiff(history, pinned, 13)).toEqual({
      all_pinned_match: true,
      mismatched_fields: [],
      dropped_items: 0,
      summarized_items: 13,
    });
  });

  it("names all ten fields when the pinned message is gone or unreadable", () => {
    const gone = pinnedDiff([message("assistant", "Σύνοψη.")], pinned, 1);
    const torn = pinnedDiff([message("system", `${PINNED_HEADER}{"project_id":`)], pinned, 1);
    for (const diff of [gone, torn]) {
      expect(diff.all_pinned_match).toBe(false);
      expect(diff.mismatched_fields).toHaveLength(10);
    }
  });

  it("does not take a pinned text from a summary or a user message", () => {
    const text = `${PINNED_HEADER}${canonicalJson(pinned)}`;
    for (const role of ["assistant", "user"] as const)
      expect(pinnedDiff([message(role, text)], pinned, 1).all_pinned_match).toBe(false);
  });

  it.each([
    ["project_id", { project_id: "proj-2" }],
    ["repo_root", { repo_root: "/tmp/other" }],
    ["git_branch", { git_branch: "main" }],
    ["git_head_sha", { git_head_sha: "0".repeat(40) }],
    ["open_acs", { open_acs: [] }],
    ["modified_files", { modified_files: ["src/paginate.js"] }],
    ["key_decisions", { key_decisions: [] }],
    ["language_preference", { language_preference: "en" }],
    ["active_constraints", { active_constraints: [] }],
  ])("finds a changed %s", (field, change) => {
    const history = compactHistory(canonicalJson({ ...pinned, ...change }), "Σύνοψη.");
    const diff = pinnedDiff(history, pinned, 1);
    expect(diff).toMatchObject({ all_pinned_match: false, mismatched_fields: [field] });
  });

  it("finds a Greek goal that lost one letter or changed its Unicode form", () => {
    const contract = pinned.active_contract;
    if (contract === undefined) throw new Error("the pinned state has no contract");
    for (const goal of [contract.goal.replace("ό", "ο"), contract.goal.normalize("NFD")]) {
      const text = canonicalJson({ ...pinned, active_contract: { ...contract, goal } });
      const diff = pinnedDiff(compactHistory(text, "Σύνοψη."), pinned, 1);
      expect(diff).toMatchObject({
        all_pinned_match: false,
        mismatched_fields: ["active_contract"],
      });
    }
  });

  it("wants the same text, not only the same values", () => {
    const spaced = JSON.stringify(pinned, null, 1);
    expect(pinnedDiff(compactHistory(spaced, "Σύνοψη."), pinned, 1)).toMatchObject({
      all_pinned_match: false,
      mismatched_fields: [],
    });
  });
});

describe("the handoff", () => {
  const write = (): string =>
    writeHandoff({
      folder: join(folder, "handoffs"),
      sessionId: "session-1",
      epoch: 1,
      pinned,
      summary: "Σύνοψη: όλα καλά.",
      createdAt: "2026-01-05T10:00:00Z",
    });

  it("is written once, fits the contract and holds the pinned state", () => {
    expect(write()).toBe("compaction-1.json");
    expect(readHandoffs(join(folder, "handoffs"))).toEqual([
      expect.objectContaining({ pinned_state: pinned, summary_md: "Σύνοψη: όλα καλά." }),
    ]);
    const before = readFileSync(join(folder, "handoffs/compaction-1.json"), "utf8");
    expect(write).toThrow(/EEXIST/);
    expect(readFileSync(join(folder, "handoffs/compaction-1.json"), "utf8")).toBe(before);
  });

  it("counts a broken handoff file, and says that it cannot be read", () => {
    write();
    writeFileSync(join(folder, "handoffs/compaction-2.json"), "{");
    expect(readHandoffs(join(folder, "handoffs"))).toEqual([expect.anything(), null]);
    expect(readHandoffs(join(folder, "nothing"))).toEqual([]);
  });
});
