/**
 * What a turn of a run shows, worked out without a browser (plan H13 "Turn inspector", §14). The snapshots are the record of the
 * kernel: these fixtures have the shape of what it keeps, and each test says what the page must do with it.
 */
import { expect, test } from "@playwright/test";
import { markedOf } from "../src/studio/history/marks.ts";
import {
  compactionOf,
  differenceOf,
  hooksOf,
  isOwnSnapshot,
  runTurnsOf,
  sessionTurnOf,
  slotsOf,
  type TurnSnapshot,
} from "../src/studio/history/turn.ts";

const RUN = "run-a";

const snapshot = (
  part: Record<string, unknown> = {},
  pinned: Record<string, unknown> = {},
): TurnSnapshot =>
  ({
    snapshot_id: "snap",
    session_id: "sess",
    turn_index: 1,
    ts_utc: "2026-12-26T05:00:00Z",
    model_id: "m",
    tokenizer_profile_id: "t",
    context_budget: {
      system: 10,
      procedural: 20,
      working: 30,
      skills: 40,
      history: 50,
      output_reserve: 60,
    },
    messages_manifest: [],
    hooks_executed: [],
    pinned_state: {
      project_id: "p",
      repo_root: "/r",
      git_branch: "main",
      git_head_sha: "a".repeat(40),
      open_acs: [],
      modified_files: ["a.txt"],
      key_decisions: [],
      language_preference: "el",
      active_constraints: [],
      ...pinned,
    },
    ...part,
  }) as unknown as TurnSnapshot;

test.describe("the turns of a run", () => {
  test("are the numbers that the run gives its requests, and the session turn they follow", () => {
    const events = [
      { event_type: "setup", payload: { phase: "setup" } },
      { event_type: "run_state", payload: { phase: "context", follows: { entry: "e", turn: 4 } } },
      { event_type: "tool_start", payload: { turn: 1, call: "c1" } },
      { event_type: "run_state", payload: { phase: "request", turn: 2 } },
      { event_type: "run_state", payload: { phase: "request", turn: 3 } },
      { event_type: "tool_start", payload: { turn: 3, call: "c2" } },
    ] as never;
    expect(runTurnsOf(events)).toEqual({ numbers: [1, 2, 3], follows: 4 });
  });

  test("with no context event they begin in session turn zero, and a run with no request has no turn", () => {
    expect(runTurnsOf([{ event_type: "x", payload: { phase: "setup" } }] as never)).toEqual({
      numbers: [],
      follows: 0,
    });
  });

  test("turn n of a run is session turn follows + n, as the CLI counts it", () => {
    expect(sessionTurnOf(4, 2)).toBe(6);
    expect(sessionTurnOf(0, 1)).toBe(1);
  });

  test("a snapshot of another run is not shown as ours, and one without a contract is", () => {
    expect(isOwnSnapshot(snapshot({}, { active_contract: { run_id: RUN } }), RUN)).toBe(true);
    expect(isOwnSnapshot(snapshot({}, { active_contract: { run_id: "run-b" } }), RUN)).toBe(false);
    expect(isOwnSnapshot(snapshot(), RUN)).toBe(true);
    expect(isOwnSnapshot(snapshot({}, { active_contract: null }), RUN)).toBe(true);
  });
});

test.describe("what the model had", () => {
  test("is six parts in their order, each with its tokens and its share of the whole", () => {
    const rows = slotsOf(snapshot().context_budget);
    expect(rows.map((row) => row.slot)).toEqual([
      "system",
      "procedural",
      "working",
      "skills",
      "history",
      "output_reserve",
    ]);
    expect(rows.map((row) => row.tokens)).toEqual([10, 20, 30, 40, 50, 60]);
    expect(rows.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 10);
  });

  test("with nothing in it has no share at all, and does not divide by zero", () => {
    const rows = slotsOf({
      system: 0,
      procedural: 0,
      working: 0,
      skills: 0,
      history: 0,
      output_reserve: 0,
    });
    expect(rows.every((row) => row.share === 0)).toBe(true);
  });
});

test.describe("the difference to the turn before", () => {
  test("has nothing to compare when the turn before is not kept", () => {
    expect(differenceOf(null, snapshot())).toBeNull();
  });

  test("counts the change of each part, the files that came and went, and a new commit", () => {
    const before = snapshot({}, { modified_files: ["a.txt", "gone.txt"] });
    const now = snapshot(
      {
        context_budget: {
          system: 10,
          procedural: 25,
          working: 30,
          skills: 40,
          history: 40,
          output_reserve: 60,
        },
      },
      { modified_files: ["a.txt", "new.txt"], git_head_sha: "b".repeat(40) },
    );
    const difference = differenceOf(before, now);
    expect(difference?.slots.find((slot) => slot.slot === "procedural")?.delta).toBe(5);
    expect(difference?.slots.find((slot) => slot.slot === "history")?.delta).toBe(-10);
    expect(difference?.filesAdded).toEqual(["new.txt"]);
    expect(difference?.filesGone).toEqual(["gone.txt"]);
    expect(difference?.commitChanged).toBe(true);
  });
});

test.describe("compaction and hooks", () => {
  test("a turn with no compaction says so with null, and never with zeros", () => {
    expect(compactionOf(snapshot())).toBeNull();
    // The answer of the server may carry the absent part as null (JSON), which is the same thing.
    expect(compactionOf(snapshot({ compaction_diff: null }))).toBeNull();
  });

  test("a compaction says what stayed pinned and how many items were dropped or summarized", () => {
    const found = compactionOf(
      snapshot({
        compaction_diff: {
          all_pinned_match: false,
          mismatched_fields: ["git_branch"],
          dropped_items: 7,
          summarized_items: 3,
        },
      }),
    );
    expect(found).toEqual({
      pinnedMatch: false,
      mismatched: ["git_branch"],
      dropped: 7,
      summarized: 3,
    });
  });

  test("hooks come with their event, their status and their time, in the order they ran", () => {
    const hooks = hooksOf(
      snapshot({
        hooks_executed: [
          {
            hook_id: "h1",
            event: "PreToolUse",
            status: "ok",
            decision: "allow",
            duration_ms: 12,
            output_bytes: 0,
          },
          {
            hook_id: "h2",
            event: "PostToolUse",
            status: "timeout",
            duration_ms: 5000,
            output_bytes: 0,
          },
        ],
      }),
    );
    expect(hooks.map((hook) => [hook.hookId, hook.event, hook.status, hook.ms])).toEqual([
      ["h1", "PreToolUse", "ok", 12],
      ["h2", "PostToolUse", "timeout", 5000],
    ]);
  });
});

test.describe("the words that were found", () => {
  test("marks every place of the words, without accents and in any case, and keeps the text as it was said", () => {
    expect(markedOf("Γειά σου, γεια και ΓΕΙΑ.", "γεια")).toEqual([
      { text: "Γειά", found: true },
      { text: " σου, ", found: false },
      { text: "γεια", found: true },
      { text: " και ", found: false },
      { text: "ΓΕΙΑ", found: true },
      { text: ".", found: false },
    ]);
  });

  test("a word that is not in the text is marked nowhere", () => {
    expect(markedOf("Γεια.", "καλημέρα")).toEqual([{ text: "Γεια.", found: false }]);
  });
});
