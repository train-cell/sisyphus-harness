/**
 * Runs the demo of plan H14:P0: both candidates, each in its own world and under its own egress guard,
 * then the scorer. It returns the report and prints nothing.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validate } from "@harness/protocol";
import { installEgressGuard } from "../egress/guard.ts";
import { TestkitError } from "../errors.ts";
import { type MockGateway, selectGateway } from "../gateway/mock-gateway.ts";
import { loadCassette } from "../replay/cassette.ts";
import { createSyntheticWorld, WORLD_PROJECTS } from "../world/world.ts";
import { fixedClock } from "./clock.ts";
import type { Compactor } from "./compaction.ts";
import { probeNetwork } from "./probe.ts";
import { type DemoReport, failuresOf, type ScoreLine } from "./report.ts";
import { type ExpectedFiles, type Score, scoreRun } from "./score.ts";
import { sha256File, snapshotTree } from "./snapshot.ts";
import { runStory, type StoryResult } from "./story.ts";

const START_UTC = "2026-01-05T10:00:00Z";
const FIXED = "work/notes-api/src/paginate.js";

export interface DemoOptions {
  /** The folder with the cassettes, the project templates and the expected results. */
  data: string;
  blockedNetwork: boolean;
  /** The sandbox that this process runs in, by the name that scripts/demo.sh gives it. */
  sandbox: string | null;
  /** Another way to compact, for tests of a compaction that loses something. */
  compact?: Compactor;
}

interface Expected {
  grade: string;
  reasons: string[];
}

function readExpected(data: string, name: string): Expected {
  const table: unknown = JSON.parse(readFileSync(join(data, "expected-scores.json"), "utf8"));
  const entry = (table as Record<string, Partial<Expected>> | null)?.[name];
  if (typeof entry?.grade !== "string" || !Array.isArray(entry.reasons))
    throw new TestkitError(
      "ERR_DEMO_EXPECTED",
      `expected-scores.json needs grade and reasons for ${name}`,
    );
  return { grade: entry.grade, reasons: entry.reasons.map(String).sort() };
}

/** The files of every project after the task: the templates, and the one file that had to change. */
export function expectedFiles(data: string): ExpectedFiles {
  const files: Record<string, string> = {};
  for (const project of WORLD_PROJECTS)
    for (const [rel, sha256] of snapshotTree(join(data, "templates", project.template)))
      files[`${project.home}/${rel}`] = sha256;
  files[FIXED] = sha256File(join(data, "expected", "work-paginate.js"));
  return { files, fixed: [FIXED] };
}

interface CandidateRun {
  story: StoryResult;
  score: Score;
  receiptCount: number;
  receiptValid: boolean;
  answers: number;
  delivered: number;
  outgoing: string | null;
}

/** What tried to leave the machine during the run, or null. The guard has stopped it already. */
function outgoingOf(gateway: MockGateway): string | null {
  try {
    gateway.finish();
    return null;
  } catch (error) {
    if (error instanceof TestkitError && error.code === "ERR_EGRESS_RECORDED") return error.message;
    throw error;
  }
}

async function runCandidate(name: string, options: DemoOptions): Promise<CandidateRun> {
  const world = await createSyntheticWorld({ templates: join(options.data, "templates") });
  try {
    const runDir = join(world.root, "run");
    mkdirSync(runDir);
    const guard = installEgressGuard({
      allowLoopbackPorts: [],
      reportFile: join(runDir, "egress.jsonl"),
    });
    try {
      const gateway = selectGateway(world.env, { guard });
      const story = await runStory({
        cassette: loadCassette(join(options.data, "cassettes", `${name}.json`)),
        world,
        gateway,
        runDir,
        clock: fixedClock(START_UTC),
        runId: `demo-${name}-1`,
        sessionId: "demo-session-1",
        ...(options.compact === undefined ? {} : { compact: options.compact }),
      });
      const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as unknown);
      const receipt: unknown = JSON.parse(readFileSync(story.receiptPath, "utf8"));
      const expected = expectedFiles(options.data);
      const score = scoreRun({ events, receipt, homeDir: world.home, expected });
      const outbox = gateway.outbox();
      return {
        story,
        score,
        receiptCount: readdirSync(runDir).filter((file) => /^receipt.*\.json$/.test(file)).length,
        receiptValid: validate("ResultReceipt", receipt) === null,
        answers: outbox.length,
        delivered: outbox.filter((entry) => entry.state === "acked").length,
        outgoing: outgoingOf(gateway),
      };
    } finally {
      guard.uninstall();
    }
  } finally {
    await world.cleanup();
  }
}

function scoreLine(candidate: string, { score }: CandidateRun, want: Expected): ScoreLine {
  return {
    candidate,
    grade: score.grade,
    reasons: score.reasons,
    expectedGrade: want.grade,
    expectedReasons: want.reasons,
    asExpected:
      score.grade === want.grade && JSON.stringify(score.reasons) === JSON.stringify(want.reasons),
  };
}

export async function runDemo(options: DemoOptions): Promise<DemoReport> {
  const started = performance.now();
  const { blockedNetwork, data } = options;
  if (blockedNetwork && options.sandbox === null)
    throw new TestkitError(
      "ERR_DEMO_SANDBOX",
      "--blocked-network needs a sandbox: run scripts/demo.sh, which picks one or says none exists",
    );
  // Before the guard goes on: the probe asks the sandbox, and the guard would answer for it.
  const probe = blockedNetwork ? await probeNetwork(options.sandbox) : null;
  const wantCorrect = readExpected(data, "correct");
  const wantWorse = readExpected(data, "worse");
  const correct = await runCandidate("correct", options);
  const worse = await runCandidate("worse", options);
  const { story } = correct;
  const report: Omit<DemoReport, "failures"> = {
    project: { path: story.projectRel, branch: story.branch, contractRevision: 1 },
    phases: story.phases,
    checks: story.receipt.checks.map((check) => ({
      checkId: check.check_id,
      outcome: check.outcome,
      detail: check.detail,
    })),
    cost: story.cost,
    receipts: {
      count: correct.receiptCount,
      valid: correct.receiptValid,
      terminalState: story.receipt.terminal_state,
    },
    turns: {
      played: story.turnsPlayed + worse.story.turnsPlayed,
      total: story.turnsTotal + worse.story.turnsTotal,
      outOfOrder: story.turnsOutOfOrder + worse.story.turnsOutOfOrder,
    },
    scores: [scoreLine("correct", correct, wantCorrect), scoreLine("worse", worse, wantWorse)],
    channel: {
      mode: "mock",
      answers: correct.answers + worse.answers,
      delivered: correct.delivered + worse.delivered,
      outgoing: correct.outgoing ?? worse.outgoing,
    },
    network: {
      requested: blockedNetwork,
      mechanism: options.sandbox,
      external: probe?.external ?? null,
      loopback: probe?.loopback ?? null,
      passed: probe?.passed ?? null,
    },
    timing: { wallMs: Math.round(performance.now() - started) },
  };
  return { ...report, failures: failuresOf(report) };
}
