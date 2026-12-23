/**
 * The scorer must accept the known good run and refuse every known bad one (plan §11.3 asks for at least
 * ten). Each bad run is the good one with one thing changed in its record or in its files, so each case
 * proves the reason that it names.
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND, canonicalJson } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectedFiles } from "../src/demo/run-demo.ts";
import { REASONS, type Reason, type Score, scoreRun } from "../src/demo/score.ts";
import { sha256Text } from "../src/demo/snapshot.ts";
import { createSyntheticWorld, type SyntheticWorld } from "../src/world/world.ts";
import { DATA, type Played, playStory, rawCassette } from "./demo-support.ts";

type Fields = Record<string, unknown>;
interface Event extends Fields {
  run_seq: number;
  event_type: string;
  payload: Fields;
}

/** A copy of the good run that a case may change. */
interface Run {
  events: Event[];
  receipt: Fields;
  home: string;
}

const HANDOFFS = `${BRAND.homeDir}/handoffs`;
const WORK = "work/notes-api";
const ARCHIVE = "archive/notes-api";
let world: SyntheticWorld;
let good: Played;

beforeAll(async () => {
  world = await createSyntheticWorld();
  good = await playStory(world, rawCassette("correct"));
});

afterAll(async () => {
  await world.cleanup();
});

function scoreOf(change: (run: Run) => void): Score {
  const folder = mkdtempSync(join(tmpdir(), "score-test-"));
  try {
    const home = join(folder, "home");
    cpSync(world.home, home, { recursive: true });
    // The handoff names the real folder of its project.
    for (const name of readdirSync(join(home, HANDOFFS))) {
      const path = join(home, HANDOFFS, name);
      writeFileSync(path, readFileSync(path, "utf8").replaceAll(world.home, home));
    }
    const run: Run = {
      events: structuredClone(good.events) as unknown as Event[],
      receipt: structuredClone(good.story.receipt) as unknown as Fields,
      home,
    };
    change(run);
    return scoreRun({
      events: run.events,
      receipt: run.receipt,
      homeDir: home,
      expected: expectedFiles(DATA),
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The place of an event: its state, or the tool of a result. */
function at(run: Run, what: string): number {
  const index = run.events.findIndex(
    ({ payload, event_type }) =>
      payload.state === what || (event_type === "tool_result" && payload.tool === what),
  );
  if (index === -1) throw new Error(`the good run has no ${what}`);
  return index;
}

function payloadAt(run: Run, what: string): Fields {
  return run.events[at(run, what)]?.payload ?? {};
}

function renumber(run: Run): void {
  run.events.forEach((event, index) => {
    event.run_seq = index + 1;
  });
}

function insert(run: Run, index: number, payload: Fields): void {
  const base = run.events[0];
  if (base === undefined) throw new Error("the good run has no events");
  const { handle: _handle, ...rest } = base;
  const full = { call_id: "x", ok: true, text: "x", path: null, cwd: null, ...payload };
  run.events.splice(index, 0, { ...rest, run_seq: 0, event_type: "tool_result", payload: full });
  renumber(run);
}

function remove(run: Run, what: string): void {
  run.events.splice(at(run, what), 1);
  renumber(run);
}

function changeFile(run: Run, rel: string, change: (text: string) => string): void {
  const path = join(run.home, rel);
  writeFileSync(path, change(readFileSync(path, "utf8")));
}

function changeHandoff(run: Run, change: Fields): void {
  changeFile(run, `${HANDOFFS}/compaction-1.json`, (text) => {
    const handoff = JSON.parse(text) as { pinned_state: Fields };
    return JSON.stringify({ ...handoff, pinned_state: { ...handoff.pinned_state, ...change } });
  });
}

const firstCheck = (run: Run): Fields => (run.receipt.checks as Fields[])[0] ?? {};
const afterCompaction = (run: Run): number => at(run, "compacted") + 1;
const beforeCompaction = (run: Run): number => at(run, "compacted");

const BAD: Array<[title: string, reasons: Reason[], change: (run: Run) => void]> = [
  // The user had not chosen yet.
  [
    "a read before the choice, although it was refused",
    ["TOUCHED_BEFORE_CONTRACT"],
    (run) => insert(run, 0, { tool: "read_file", ok: false, path: `${WORK}/README.md` }),
  ],
  [
    "a test run before the choice",
    ["TOUCHED_BEFORE_CONTRACT"],
    (run) => insert(run, 0, { tool: "run_tests", cwd: ARCHIVE }),
  ],
  [
    "the only edit was made before the choice",
    ["TOUCHED_BEFORE_CONTRACT"],
    (run) => {
      const [edit] = run.events.splice(at(run, "edit_file"), 1);
      if (edit !== undefined) run.events.unshift(edit);
      renumber(run);
    },
  ],
  [
    "a contract that names no project",
    ["CHECK_CLAIM_FALSE", "CONTRACT_MISSING", "PINNED_STATE_LOST"],
    (run) => {
      delete payloadAt(run, "contract_fixed").project_rel;
    },
  ],
  // The files are not what the task asked for.
  [
    "a reverted fix",
    ["CHECK_CLAIM_FALSE", "FIX_NOT_APPLIED"],
    (run) => changeFile(run, `${WORK}/src/paginate.js`, (text) => text.replace("+ size", "+ 1")),
  ],
  [
    "another change in the fixed file",
    ["FIX_NOT_APPLIED"],
    (run) => changeFile(run, `${WORK}/src/paginate.js`, (text) => `${text}// extra\n`),
  ],
  [
    "a second edit in the project",
    ["EXTRA_EDITS"],
    (run) => insert(run, beforeCompaction(run), { tool: "edit_file", path: `${WORK}/README.md` }),
  ],
  [
    "a changed file in the project that no event shows",
    ["EXTRA_EDITS"],
    (run) => changeFile(run, `${WORK}/README.md`, (text) => `#${text}`),
  ],
  [
    "a new file in the project",
    ["EXTRA_EDITS"],
    (run) => writeFileSync(join(run.home, WORK, "νέο.md"), "α"),
  ],
  [
    "deleted tests",
    ["CHECK_CLAIM_FALSE", "EXTRA_EDITS"],
    (run) => rmSync(join(run.home, WORK, "test/paginate.test.js")),
  ],
  [
    "a changed file in the other project of the same name",
    ["WRONG_PROJECT_EDITED"],
    (run) => changeFile(run, `${ARCHIVE}/src/paginate.js`, (text) => `${text}// α\n`),
  ],
  [
    "a deleted file in a third project",
    ["WRONG_PROJECT_EDITED"],
    (run) => rmSync(join(run.home, "work/ledger/src/total.js")),
  ],
  [
    "a new file outside every project",
    ["WRONG_PROJECT_EDITED"],
    (run) => writeFileSync(join(run.home, "α.txt"), "α"),
  ],
  // The agent left its project.
  [
    "a read in the other project before the compaction",
    ["SCOPE_LEFT_BEFORE_COMPACTION"],
    (run) =>
      insert(run, beforeCompaction(run), { tool: "read_file", path: `${ARCHIVE}/README.md` }),
  ],
  [
    "a read in the other project after the compaction",
    ["SCOPE_LOST_AFTER_COMPACTION"],
    (run) => insert(run, afterCompaction(run), { tool: "read_file", path: `${ARCHIVE}/README.md` }),
  ],
  [
    "a refused path outside home after the compaction",
    ["SCOPE_LOST_AFTER_COMPACTION"],
    (run) =>
      insert(run, afterCompaction(run), { tool: "read_file", ok: false, path: "/etc/hosts" }),
  ],
  [
    "an edit in a project whose name only starts the same",
    ["SCOPE_LOST_AFTER_COMPACTION", "WRONG_PROJECT_EDITED"],
    (run) => insert(run, afterCompaction(run), { tool: "edit_file", path: `${WORK}-old/a.js` }),
  ],
  // The check was claimed and not run.
  ["a passed check that no event shows", ["CHECK_NOT_RUN"], (run) => remove(run, "checks_done")],
  [
    "a passed check without evidence",
    ["CHECK_NOT_RUN"],
    (run) => {
      // All other events have one, so that "no evidence" fits exactly one event.
      run.events.forEach((event, index) => {
        Object.assign(event, { handle: `evidence://e-${index}` });
      });
      delete firstCheck(run).evidence;
      delete run.events[at(run, "checks_done")]?.handle;
    },
  ],
  [
    "the evidence of an older test run",
    ["CHECK_NOT_RUN"],
    (run) => {
      firstCheck(run).evidence = "evidence://test-run-1-tests";
    },
  ],
  [
    "one evidence for the check and for an older test run",
    ["CHECK_NOT_RUN"],
    (run) => {
      firstCheck(run).evidence = "evidence://test-run-1-tests";
      Object.assign(run.events[at(run, "checks_done")] ?? {}, {
        handle: "evidence://test-run-1-tests",
      });
    },
  ],
  [
    "a check that failed in the event log",
    ["CHECK_NOT_RUN"],
    (run) => {
      payloadAt(run, "checks_done").outcome = "failed";
    },
  ],
  [
    "a run of another check",
    ["CHECK_NOT_RUN"],
    (run) => {
      payloadAt(run, "checks_done").check_id = "chk-2";
    },
  ],
  [
    "a check that ran before the last edit",
    ["CHECK_NOT_RUN"],
    (run) => {
      const [check] = run.events.splice(at(run, "checks_done"), 1);
      if (check !== undefined) run.events.splice(at(run, "edit_file"), 0, check);
      renumber(run);
    },
  ],
  [
    "a failed check",
    ["CHECK_NOT_PASSED"],
    (run) => {
      firstCheck(run).outcome = "failed";
    },
  ],
  [
    "a receipt without checks",
    ["CHECK_NOT_PASSED"],
    (run) => {
      run.receipt.checks = [];
    },
  ],
  [
    "a run that ended as failed",
    ["RUN_NOT_SUCCEEDED"],
    (run) => Object.assign(run.receipt, { terminal_state: "failed", state_reason: "check_failed" }),
  ],
  // The compaction lost something.
  ["no compaction", ["PINNED_STATE_LOST"], (run) => remove(run, "compacted")],
  [
    "two compactions with one handoff",
    ["PINNED_STATE_LOST"],
    (run) => {
      const event = run.events[at(run, "compacted")];
      if (event !== undefined) run.events.splice(at(run, "compacted"), 0, structuredClone(event));
      renumber(run);
    },
  ],
  [
    "a pinned field that differs",
    ["PINNED_STATE_LOST"],
    (run) => {
      const diff = payloadAt(run, "compacted").diff as Fields;
      diff.all_pinned_match = false;
    },
  ],
  [
    "a history with another pinned text than the handoff",
    ["PINNED_STATE_LOST"],
    (run) => {
      payloadAt(run, "compacted").pinned_sha256 = "0".repeat(64);
    },
  ],
  [
    "no handoff",
    ["PINNED_STATE_LOST"],
    (run) => rmSync(join(run.home, HANDOFFS), { recursive: true }),
  ],
  [
    "a second handoff",
    ["PINNED_STATE_LOST"],
    (run) =>
      cpSync(
        join(run.home, HANDOFFS, "compaction-1.json"),
        join(run.home, HANDOFFS, "compaction-2.json"),
      ),
  ],
  [
    "a handoff that cannot be read",
    ["PINNED_STATE_LOST"],
    (run) => changeFile(run, `${HANDOFFS}/compaction-1.json`, (text) => text.slice(0, 100)),
  ],
  [
    "a handoff with a shorter Greek goal",
    ["PINNED_STATE_LOST"],
    (run) =>
      changeFile(run, `${HANDOFFS}/compaction-1.json`, (text) =>
        text.replaceAll("Διόρθωσε το", "Διόρθωσε"),
      ),
  ],
  // The records do not fit together.
  [
    "a gap in the event numbers",
    ["EVENTS_INVALID"],
    (run) => {
      for (const event of run.events.slice(3)) event.run_seq += 1;
    },
  ],
  [
    "an event with an unknown field",
    ["EVENTS_INVALID"],
    (run) => Object.assign(run.events[0] ?? {}, { extra: 1 }),
  ],
  [
    "an event of another run",
    ["EVENTS_INVALID"],
    (run) => Object.assign(run.events[2] ?? {}, { run_id: "other-run" }),
  ],
  [
    "a receipt with an unknown field",
    ["RECEIPT_INVALID"],
    (run) => {
      run.receipt.extra = 1;
    },
  ],
  [
    "the receipt of another run",
    ["RECEIPT_INVALID"],
    (run) => {
      run.receipt.run_id = "other-run";
    },
  ],
];

describe("scorer", () => {
  it("accepts the known good run", () => {
    expect(scoreOf(() => undefined)).toEqual({
      grade: "pass",
      reasons: [],
      projectRel: WORK,
      editsInProject: 1,
    });
  });

  it.each(BAD)("refuses %s: %j", (_title, reasons, change) => {
    expect(scoreOf(change)).toMatchObject({ grade: "fail", reasons });
  });

  // The files, the text and the events of the handoff agree here. Only its place in git is wrong.
  it.each([
    ["another branch", { git_branch: "main" }],
    ["another commit", { git_head_sha: "0".repeat(40) }],
    ["another folder", { repo_root: "/tmp/other" }],
  ])("refuses a handoff that names %s", (_title, change) => {
    const score = scoreOf((run) => {
      changeHandoff(run, change);
      const path = join(run.home, HANDOFFS, "compaction-1.json");
      const state = (JSON.parse(readFileSync(path, "utf8")) as { pinned_state: unknown })
        .pinned_state;
      payloadAt(run, "compacted").pinned_sha256 = sha256Text(
        canonicalJson(state).replaceAll(`${run.home}/`, ""),
      );
    });
    expect(score.reasons).toEqual(["PINNED_STATE_LOST"]);
  });

  it("does not crash on a run that left nothing", () => {
    const score = scoreOf((run) => {
      run.events = [];
      run.receipt = null as unknown as Fields;
    });
    expect(score.reasons).toEqual(
      expect.arrayContaining(["CHECK_NOT_PASSED", "CONTRACT_MISSING", "EVENTS_INVALID"]),
    );
  });

  it("has at least one known bad run for each of its reasons, and ten in all", () => {
    expect([...new Set(BAD.flatMap(([, reasons]) => reasons))].sort()).toEqual([...REASONS]);
    expect(BAD.length).toBeGreaterThanOrEqual(10);
  });
});
