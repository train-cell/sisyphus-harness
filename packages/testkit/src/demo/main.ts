/**
 * The demo entry point: `node packages/testkit/src/demo/main.ts [--json] [--blocked-network]`, called by
 * scripts/demo.sh. Exit codes follow plan H12: 0 success, 1 a check or score is wrong, 2 invalid request,
 * 6 the requested sandbox is not available.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "@harness/protocol";
import { TestkitError } from "../errors.ts";
import { loadCassette } from "../replay/cassette.ts";
import { createSyntheticWorld } from "../world/world.ts";
import { fixedClock } from "./clock.ts";
import { probeNetwork } from "./probe.ts";
import { type DemoReport, renderJson, renderText, type ScoreLine } from "./report.ts";
import { type Score, scoreRun, type WatchedFile } from "./score.ts";
import { sha256File } from "./snapshot.ts";
import { runStory, type StoryResult } from "./story.ts";

const DATA = fileURLToPath(new URL("../../../../evals/dev/demo/", import.meta.url));
const START_UTC = "2026-01-05T10:00:00Z";
const CANDIDATES = ["correct", "worse"] as const;

interface Options {
  json: boolean;
  blockedNetwork: boolean;
}

function parseArgs(args: string[]): Options {
  const options: Options = { json: false, blockedNetwork: false };
  for (const arg of args) {
    if (arg === "--json") options.json = true;
    else if (arg === "--blocked-network") options.blockedNetwork = true;
    else
      throw new TestkitError(
        "ERR_DEMO_ARGS",
        `unknown argument ${arg}; use --json or --blocked-network`,
      );
  }
  return options;
}

interface Expected {
  grade: string;
  reasons: string[];
}

function readExpected(): Record<string, Expected> {
  const parsed: unknown = JSON.parse(readFileSync(join(DATA, "expected-scores.json"), "utf8"));
  if (typeof parsed !== "object" || parsed === null)
    throw new TestkitError("ERR_DEMO_EXPECTED", "expected-scores.json must be an object");
  const table = parsed as Record<string, unknown>;
  const result: Record<string, Expected> = {};
  for (const name of CANDIDATES) {
    const entry = table[name] as { grade?: unknown; reasons?: unknown } | undefined;
    if (typeof entry?.grade !== "string" || !Array.isArray(entry.reasons)) {
      throw new TestkitError(
        "ERR_DEMO_EXPECTED",
        `expected-scores.json needs grade and reasons for ${name}`,
      );
    }
    result[name] = { grade: entry.grade, reasons: entry.reasons.map(String) };
  }
  return result;
}

interface CandidateRun {
  story: StoryResult;
  score: Score;
  receiptCount: number;
  receiptValid: boolean;
}

async function runCandidate(name: string, watched: WatchedFile[]): Promise<CandidateRun> {
  const world = await createSyntheticWorld();
  try {
    const cassette = loadCassette(join(DATA, "cassettes", `${name}.json`));
    const runDir = join(world.root, "run");
    const story = runStory({
      cassette,
      world,
      runDir,
      clock: fixedClock(START_UTC),
      runId: `demo-${name}-1`,
      sessionId: "demo-session-1",
    });
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as unknown);
    const receipt: unknown = JSON.parse(readFileSync(story.receiptPath, "utf8"));
    const receiptCount = readdirSync(runDir).filter((file) =>
      /^receipt.*\.json$/.test(file),
    ).length;
    const score = scoreRun({ events, receipt, homeDir: world.home, watched });
    return {
      story,
      score,
      receiptCount,
      receiptValid: validate("ResultReceipt", receipt) === null,
    };
  } finally {
    await world.cleanup();
  }
}

export async function main(args: string[]): Promise<number> {
  const started = performance.now();
  const options = parseArgs(args);
  const sandbox = process.env.HARNESS_DEMO_SANDBOX ?? null;
  if (options.blockedNetwork && sandbox === null) {
    process.stderr.write(
      "--blocked-network needs a sandbox: run scripts/demo.sh, which picks one or says none exists\n",
    );
    return 6;
  }
  const expected = readExpected();
  const watched: WatchedFile[] = [
    {
      rel: "work/notes-api/src/paginate.js",
      sha256: sha256File(join(DATA, "expected", "work-paginate.js")),
      role: "fixed",
    },
    {
      rel: "archive/notes-api/src/paginate.js",
      sha256: sha256File(join(DATA, "templates", "notes-api-archive", "src", "paginate.js")),
      role: "untouched",
    },
  ];
  const runs: Record<string, CandidateRun> = {};
  for (const name of CANDIDATES) runs[name] = await runCandidate(name, watched);
  const correct = runs.correct;
  if (correct === undefined)
    throw new TestkitError("ERR_DEMO_RUN", "the correct candidate did not run");

  const scores: ScoreLine[] = CANDIDATES.map((name) => {
    const run = runs[name];
    const want = expected[name];
    if (run === undefined || want === undefined)
      throw new TestkitError("ERR_DEMO_RUN", `no run for ${name}`);
    const asExpected =
      run.score.grade === want.grade &&
      JSON.stringify(run.score.reasons) === JSON.stringify([...want.reasons].sort());
    return {
      candidate: name,
      grade: run.score.grade,
      reasons: run.score.reasons,
      expectedGrade: want.grade,
      expectedReasons: [...want.reasons].sort(),
      asExpected,
    };
  });

  let network: DemoReport["network"] = {
    requested: options.blockedNetwork,
    mechanism: sandbox,
    external: null,
    loopback: null,
    passed: null,
  };
  if (options.blockedNetwork) {
    const probe = await probeNetwork(sandbox);
    network = {
      ...network,
      external: probe.external,
      loopback: probe.loopback,
      passed: probe.passed,
    };
  }

  const story = correct.story;
  const phasesOk = story.phases.every((phase) => phase.ok);
  const checksOk = story.receipt.terminal_state === "succeeded";
  const receiptOk = correct.receiptCount === 1 && correct.receiptValid;
  const scoresOk = scores.every((line) => line.asExpected);
  const inOrder = runs.worse?.story.turnsOutOfOrder === 0 && story.turnsOutOfOrder === 0;
  const networkOk = !options.blockedNetwork || network.passed === true;
  const report: DemoReport = {
    project: { path: story.projectRel, branch: story.branch, contractRevision: 1 },
    phases: story.phases.map((phase) => ({
      id: phase.id,
      title: phase.title,
      ok: phase.ok,
      answer: phase.answer,
    })),
    checks: story.receipt.checks.map((check) => ({
      checkId: check.check_id,
      outcome: check.outcome,
      detail: check.detail,
    })),
    cost: {
      fresh: story.cost.fresh,
      cached: story.cost.cached,
      output: story.cost.output,
      usd: story.cost.usd,
      source: story.cost.source,
    },
    receipts: {
      count: correct.receiptCount,
      valid: correct.receiptValid,
      terminalState: story.receipt.terminal_state,
    },
    turns: {
      played: story.turnsPlayed,
      total: story.turnsTotal,
      outOfOrder: story.turnsOutOfOrder,
    },
    scores,
    network,
    ok: phasesOk && checksOk && receiptOk && scoresOk && networkOk && inOrder,
    timing: { wallMs: Math.round(performance.now() - started) },
  };
  process.stdout.write(options.json ? renderJson(report) : renderText(report));
  return report.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
      process.exitCode = error instanceof TestkitError && error.code === "ERR_DEMO_ARGS" ? 2 : 1;
    });
}
