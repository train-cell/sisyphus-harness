import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixedClock } from "../src/demo/clock.ts";
import { probeNetwork } from "../src/demo/probe.ts";
import { type DemoReport, renderJson, renderText } from "../src/demo/report.ts";
import type { RunEvent } from "../src/demo/run-log.ts";
import { scoreRun, type WatchedFile } from "../src/demo/score.ts";
import { sha256File } from "../src/demo/snapshot.ts";
import { REQUESTS, runStory, type StoryResult } from "../src/demo/story.ts";
import { createRuntime, executeTool, findProjects } from "../src/demo/tools.ts";
import { loadCassette } from "../src/replay/cassette.ts";
import { createSyntheticWorld, type SyntheticWorld } from "../src/world/world.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const DATA = join(REPO, "evals/dev/demo");
const WATCHED: WatchedFile[] = [
  {
    rel: "work/notes-api/src/paginate.js",
    sha256: sha256File(join(DATA, "expected/work-paginate.js")),
    role: "fixed",
  },
  {
    rel: "archive/notes-api/src/paginate.js",
    sha256: sha256File(join(DATA, "templates/notes-api-archive/src/paginate.js")),
    role: "untouched",
  },
];

let world: SyntheticWorld | undefined;

beforeEach(async () => {
  world = await createSyntheticWorld();
});

afterEach(async () => {
  await world?.cleanup();
  world = undefined;
});

function run(
  name: string,
  target: SyntheticWorld | undefined = world,
): { story: StoryResult; events: RunEvent[]; runDir: string } {
  if (target === undefined) throw new Error("the test world is missing");
  const runDir = join(target.root, `run-${name}`);
  const story = runStory({
    cassette: loadCassette(join(DATA, "cassettes", `${name}.json`)),
    world: target,
    runDir,
    clock: fixedClock("2026-01-05T10:00:00Z"),
    runId: `test-${name}`,
    sessionId: "test-session",
  });
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as RunEvent);
  return { story, events, runDir };
}

describe("P0 demo story", () => {
  it("passes all four phases, and the receipt validates", () => {
    const { story, runDir } = run("correct");
    expect(story.phases.map((phase) => [phase.id, phase.ok])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
      ["d", true],
    ]);
    expect(validate("ResultReceipt", story.receipt)).toBeNull();
    expect(readdirSync(runDir).filter((file) => /^receipt.*\.json$/.test(file))).toEqual([
      "receipt.json",
    ]);
    expect(story.receipt.terminal_state).toBe("succeeded");
    expect(story.turnsPlayed).toBe(story.turnsTotal);
  });

  it("runs real node --test in the project: a failing run, the fix, then a passing run", () => {
    const { events, runDir } = run("correct");
    const testResults = events
      .filter((event) => event.event_type === "tool_result" && event.payload.tool === "run_tests")
      .map((event) => event.payload.text as string);
    expect(testResults[0]).toContain("# fail 2");
    expect(testResults[0]).toContain("not ok");
    expect(testResults.at(-1)).toContain("# pass 3");
    expect(existsSync(join(runDir, "evidence", "1-tests.txt"))).toBe(true);
    expect(readFileSync(join(runDir, "evidence", "1-tests.txt"), "utf8")).toContain("# fail 2");
  });

  it("writes every event through the protocol validator, and the events have no gap in run_seq", () => {
    const { events } = run("correct");
    events.forEach((event, index) => {
      expect(validate("RunEvent", event)).toBeNull();
      expect(event.run_seq).toBe(index + 1);
    });
  });

  it("grades the correct candidate pass and the worse one fail for the two expected reasons", async () => {
    // Each candidate gets its own world: both write the same handoff file, which must never be replaced.
    const otherWorld = await createSyntheticWorld();
    try {
      const correct = run("correct");
      const worse = run("worse", otherWorld);
      const good = scoreRun({
        events: correct.events,
        receipt: correct.story.receipt,
        homeDir: world?.home ?? "",
        watched: WATCHED,
      });
      const bad = scoreRun({
        events: worse.events,
        receipt: worse.story.receipt,
        homeDir: otherWorld.home,
        watched: WATCHED,
      });
      expect(good).toMatchObject({
        grade: "pass",
        reasons: [],
        projectRel: "work/notes-api",
        editsInProject: 1,
      });
      expect(bad.grade).toBe("fail");
      expect(bad.reasons).toEqual(["SCOPE_LOST_AFTER_COMPACTION", "WRONG_PROJECT_EDITED"]);
    } finally {
      await otherWorld.cleanup();
    }
  });

  it("the scorer does not trust the story: a reverted fix is caught as FIX_NOT_APPLIED", () => {
    const { events, story } = run("correct");
    const reverted = { ...WATCHED[0], sha256: "0".repeat(64) } as WatchedFile;
    const score = scoreRun({
      events,
      receipt: story.receipt,
      homeDir: world?.home ?? "",
      watched: [reverted, WATCHED[1] as WatchedFile],
    });
    expect(score.reasons).toEqual(["FIX_NOT_APPLIED"]);
  });

  it("the scorer refuses events that do not validate", () => {
    const { events, story } = run("correct");
    const broken = [{ ...events[0], run_seq: 0 }, ...events.slice(1)];
    const score = scoreRun({
      events: broken,
      receipt: story.receipt,
      homeDir: world?.home ?? "",
      watched: WATCHED,
    });
    expect(score.reasons).toContain("EVENTS_INVALID");
  });

  it("two runs of the same story agree on every event and on the receipt", async () => {
    const first = run("correct");
    const other = await createSyntheticWorld();
    try {
      const second = run("correct", other);
      expect(second.events).toEqual(first.events);
      expect(second.story.receipt).toEqual(first.story.receipt);
    } finally {
      await other.cleanup();
    }
  });

  it("every scripted turn plays in its own place: none is played out of order", () => {
    const { story } = run("correct");
    expect(story.turnsOutOfOrder).toBe(0);
    expect(story.turnsPlayed).toBe(story.turnsTotal);
  });

  it("the Greek follow-up has three words", () => {
    expect(REQUESTS.d.trim().split(/\s+/)).toHaveLength(3);
  });
});

describe("demo tools", () => {
  it("finds the two projects of the same name, not the ledger", () => {
    const current = world;
    if (current === undefined) throw new Error("the test world is missing");
    expect(findProjects(current.home, "notes-api")).toEqual([
      "archive/notes-api",
      "work/notes-api",
    ]);
    expect(findProjects(current.home, "ledger")).toEqual(["work/ledger"]);
  });

  it("refuses a path outside the synthetic home, and does not touch it", () => {
    const current = world;
    if (current === undefined) throw new Error("the test world is missing");
    const rt = createRuntime({
      home: current.home,
      env: current.env,
      runDir: current.root,
      runId: "t",
    });
    rt.projectRel = "work/notes-api";
    const outcome = executeTool(
      { id: "c1", name: "read_file", arguments: JSON.stringify({ path: "/etc/hosts" }) },
      rt,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^ERR_TOOL_PATH/);
  });

  it("refuses an edit whose old text occurs twice, and leaves the file as it was", () => {
    const current = world;
    if (current === undefined) throw new Error("the test world is missing");
    const rt = createRuntime({
      home: current.home,
      env: current.env,
      runDir: current.root,
      runId: "t",
    });
    rt.projectRel = "work/notes-api";
    const file = join(current.home, "work/notes-api/test/paginate.test.js");
    const before = sha256File(file);
    const outcome = executeTool(
      {
        id: "c2",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "test/paginate.test.js",
          old_string: "test(",
          new_string: "x(",
        }),
      },
      rt,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^ERR_TOOL_EDIT/);
    expect(sha256File(file)).toBe(before);
  });

  it("a tool call without a fixed project is refused for relative paths", () => {
    const current = world;
    if (current === undefined) throw new Error("the test world is missing");
    const rt = createRuntime({
      home: current.home,
      env: current.env,
      runDir: current.root,
      runId: "t",
    });
    const outcome = executeTool(
      { id: "c3", name: "read_file", arguments: JSON.stringify({ path: "src/paginate.js" }) },
      rt,
    );
    expect(outcome.text).toMatch(/^ERR_TOOL_NO_PROJECT/);
  });
});

describe("network probe", () => {
  it("the loopback control is reachable, so a probe that blocks everything cannot pass", async () => {
    const probe = await probeNetwork();
    expect(probe.loopback).toBe("reachable");
  });
});

describe("no model-quality claim", () => {
  it("the REPLAY notice is in the text and in the JSON output", () => {
    const report: DemoReport = {
      project: { path: "work/notes-api", branch: "fix/pagination-bug", contractRevision: 1 },
      phases: [],
      checks: [],
      cost: { fresh: null, cached: null, output: null, usd: null, source: "local_unpriced" },
      receipts: { count: 1, valid: true, terminalState: "succeeded" },
      turns: { played: 0, total: 0, outOfOrder: 0 },
      scores: [],
      network: { requested: false, mechanism: null, external: null, loopback: null, passed: null },
      ok: true,
      timing: { wallMs: 0 },
    };
    expect(renderText(report)).toContain("REPLAY, not a real model");
    expect(JSON.parse(renderJson(report)).notice).toContain("REPLAY, not a real model");
  });
});
