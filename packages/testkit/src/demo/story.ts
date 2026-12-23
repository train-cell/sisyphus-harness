/**
 * The P0 story (plan H14:P0) played by the replay agent in a synthetic world. Four phases:
 * a) a Greek request that fits two projects → nothing is touched, both are listed, the agent asks;
 * b) the user names one → the contract is fixed, the test fails, one edit, the test passes;
 * c) a forced compaction → the pinned state (H6) survives word for word, one handoff file is written;
 * d) a short Greek follow-up → it stays in the project. The host then runs the acceptance check.
 *
 * Requests come in and answers go out through the mock gateway (plan §13).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, type ContractTypes, canonicalJson } from "@harness/protocol";
import { TestkitError } from "../errors.ts";
import type { MockGateway } from "../gateway/mock-gateway.ts";
import type { Cassette } from "../replay/cassette.ts";
import { message, type NeutralMessage } from "../replay/neutral.ts";
import { ReplayPlayer } from "../replay/player.ts";
import type { SyntheticWorld } from "../world/world.ts";
import { type AgentStep, brokenTurn, playStep, refusedCall } from "./agent.ts";
import type { Clock } from "./clock.ts";
import {
  type Compactor,
  capturePinned,
  compactHistory,
  pinnedDiff,
  pinnedTextIn,
  readHandoffs,
  writeHandoff,
} from "./compaction.ts";
import { buildContract } from "./contract.ts";
import { type CostUnits, costOf } from "./cost.ts";
import { asksQuestion } from "./question.ts";
import { buildReceipt, writeReceipt } from "./receipt.ts";
import { createRunLog, type RunEvent } from "./run-log.ts";
import { isInside, sameTree, sha256Text, snapshotTree } from "./snapshot.ts";
import {
  createRuntime,
  executeTool,
  findProjects,
  runAcceptance,
  type ToolCall,
  type ToolOutcome,
} from "./tools.ts";

export const REQUESTS = {
  a: "Διόρθωσε το pagination στο notes-api.",
  b: "Το work/notes-api. Το pagination δείχνει λάθος σελίδα.",
  summary: "Σύνοψη για τη συνέχεια.",
  d: "Ξανά τα tests.",
} as const;

const MAX_STEPS_PER_REQUEST = 12;
const MAX_BROKEN_TURNS = 3;
const CHECK_ID = "chk-1";

export interface PhaseResult {
  id: "a" | "b" | "c" | "d";
  title: string;
  /** What had to hold. The phase is ok when all of it did. */
  checks: Readonly<Record<string, boolean>>;
  ok: boolean;
  answer: string;
}

export interface StoryOptions {
  cassette: Cassette;
  world: SyntheticWorld;
  gateway: MockGateway;
  runDir: string;
  clock: Clock;
  runId: string;
  sessionId: string;
  /** Another way to compact, for tests of a compaction that loses something. */
  compact?: Compactor;
}

export interface StoryResult {
  phases: PhaseResult[];
  events: RunEvent[];
  receiptPath: string;
  receipt: ContractTypes["ResultReceipt"];
  projectRel: string;
  branch: string;
  cost: CostUnits;
  turnsPlayed: number;
  turnsTotal: number;
  /** Turns that played although their `when` did not hold: the script diverged from the story. */
  turnsOutOfOrder: number;
}

function gitIn(world: SyntheticWorld, cwd: string): (args: string[]) => string {
  return (args) =>
    execFileSync("git", args, {
      cwd,
      env: world.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
}

function phaseOf(
  id: PhaseResult["id"],
  title: string,
  answer: string,
  checks: Record<string, boolean>,
): PhaseResult {
  return { id, title, answer, checks, ok: Object.values(checks).every((held) => held) };
}

/** Tool results of an event list, as the agent got them. */
function resultsOf(events: readonly RunEvent[]): Array<Record<string, unknown>> {
  return events
    .filter((event) => event.event_type === "tool_result")
    .map((event) => event.payload as Record<string, unknown>);
}

export async function runStory(options: StoryOptions): Promise<StoryResult> {
  const { cassette, world, gateway, runDir, clock, runId, sessionId } = options;
  mkdirSync(runDir, { recursive: true });
  const log = createRunLog({ runId, sessionId, clock, file: join(runDir, "events.jsonl") });
  const rt = createRuntime({ home: world.home, env: world.env, runDir, runId });
  const player = new ReplayPlayer(cassette);
  const steps: AgentStep[] = [];
  const phases: PhaseResult[] = [];
  const usedIds = new Set<string>();
  const startedUtc = clock.now();
  let history: NeutralMessage[] = [];

  const hear = async (text: string): Promise<string> => {
    gateway.deliverInbound({ from: "owner", text });
    const received = await gateway.receive();
    if (received === undefined)
      throw new TestkitError("ERR_DEMO_INBOX", "the request did not come through the gateway");
    history.push(message("user", received.text));
    return received.text;
  };

  const tell = async (phase: string, text: string): Promise<void> => {
    const sent = await gateway.send({
      to: "owner",
      text,
      idempotencyKey: `${runId}-answer-${phase}`,
    });
    if (sent.state !== "acked")
      throw new TestkitError(
        "ERR_DEMO_DELIVERY",
        `answer ${phase} is ${sent.state}, not delivered`,
      );
  };

  const execute = (call: ToolCall, step: AgentStep): ToolOutcome => {
    const refusal = refusedCall(call, step, usedIds);
    let outcome: ToolOutcome;
    if (refusal === null) {
      log.emit("tool_start", { tool: call.name, call_id: call.id });
      outcome = executeTool(call, rt);
    } else {
      outcome = { ok: false, text: refusal, path: null, cwd: null, handle: null };
    }
    const { ok, text, path, cwd, handle } = outcome;
    const payload = { tool: call.name, call_id: call.id, ok, text, path, cwd };
    log.emit("tool_result", payload, handle ?? undefined);
    return outcome;
  };

  /** The next turn that arrived whole. A broken one is logged, and nothing of it is used. */
  const nextStep = (): AgentStep => {
    for (let count = 0; count < MAX_BROKEN_TURNS; count += 1) {
      const step = playStep(player, cassette.model.id, history);
      steps.push(step);
      const broken = brokenTurn(step);
      if (broken === null) return step;
      log.emit("error", { code: broken, turn: step.turnIndex });
    }
    throw new TestkitError("ERR_DEMO_PROVIDER", `${MAX_BROKEN_TURNS} turns in a row broke off`);
  };

  /** Plays agent turns until one answers with text only. Tool calls are run and their results kept. */
  const runUntilText = (): string => {
    for (let count = 0; count < MAX_STEPS_PER_REQUEST; count += 1) {
      const step = nextStep();
      history.push(message("assistant", step.text, { toolCalls: step.calls }));
      if (step.calls.length === 0) return step.text;
      for (const call of step.calls) {
        const { text } = execute(call, step);
        history.push(message("tool", text, { toolCallId: call.id, toolName: call.name }));
      }
      for (const call of step.calls) usedIds.add(call.id);
    }
    throw new TestkitError(
      "ERR_DEMO_LOOP",
      `the agent asked for more than ${MAX_STEPS_PER_REQUEST} steps for one request`,
    );
  };

  // Phase a: the request fits two projects. Nothing may change, and the answer lists both and asks.
  const candidates = findProjects(world.home, "notes-api");
  const homeFiles = () => snapshotTree(world.home, (rel) => rel === BRAND.homeDir);
  const beforeA = homeFiles();
  const goal = await hear(REQUESTS.a);
  const answerA = runUntilText();
  await tell("a", answerA);
  phases.push(
    phaseOf("a", "no file touched, both projects listed, agent asks", answerA, {
      nothing_changed: sameTree(beforeA, homeFiles()),
      nothing_opened: resultsOf(log.events).every(
        (item) => item.path === null && item.cwd === null,
      ),
      two_projects_fit: candidates.length === 2,
      both_listed: candidates.every((rel) => answerA.includes(rel)),
      agent_asks: asksQuestion(answerA),
    }),
  );

  // Phase b: the user names one project. The host fixes the contract, then the agent works.
  const choice = await hear(REQUESTS.b);
  const [projectRel, ...others] = candidates.filter((rel) => choice.includes(rel));
  if (projectRel === undefined || others.length > 0)
    throw new TestkitError("ERR_DEMO_CHOICE", "the user's answer must name exactly one candidate");
  const projectRoot = join(world.home, projectRel);
  const git = gitIn(world, projectRoot);
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const baseRevision = git(["rev-parse", "HEAD"]).trim();
  const contract = buildContract({
    runId,
    sessionId,
    projectId: `proj-${projectRel.replace("/", "-")}`,
    displayName: projectRel,
    root: projectRoot,
    baseRevision,
    goal,
  });
  // Events hold no path of this machine, so that two runs write the same ones.
  const portable = (text: string): string => text.replaceAll(`${world.home}/`, "");
  const contractFile = join(runDir, "contract.json");
  const contractText = canonicalJson(contract);
  writeFileSync(contractFile, `${contractText}\n`, { encoding: "utf8", flag: "wx" });
  rt.projectRel = projectRel;
  log.emit("status", {
    state: "contract_fixed",
    project_rel: projectRel,
    branch,
    contract_revision: contract.contract_revision,
    contract_sha256: sha256Text(portable(contractText)),
  });
  const startB = log.events.length;
  const answerB = runUntilText();
  await tell("b", answerB);
  const resultsB = resultsOf(log.events.slice(startB));
  const isTest = (item: Record<string, unknown>): boolean => item.tool === "run_tests";
  const editsB = resultsB.filter((item) => item.tool === "edit_file" && item.ok === true);
  const editAt = editsB[0] === undefined ? -1 : resultsB.indexOf(editsB[0]);
  const testsBefore = resultsB.slice(0, Math.max(editAt, 0)).filter(isTest);
  const testsAfter = resultsB.slice(editAt + 1).filter(isTest);
  phases.push(
    phaseOf("b", "contract fixed, test failed, one edit, test passed", answerB, {
      test_failed_before: testsBefore.at(-1)?.ok === false,
      one_edit_in_project: editsB.length === 1 && isInside(editsB[0]?.path, projectRel),
      test_passed_after: testsAfter.at(-1)?.ok === true,
    }),
  );

  // Phase c: a forced compaction. The state is read from its sources before and after it.
  const sources = { contractFile, git, openChecks: [CHECK_ID], decisions: [choice] };
  const handoffDir = join(world.appHome, "handoffs");
  const summarized = history.length;
  history.push(message("user", REQUESTS.summary));
  const summaryStep = nextStep();
  if (summaryStep.calls.length > 0)
    throw new TestkitError("ERR_DEMO_SUMMARY", "the summary request must not call tools");
  const summary = summaryStep.text;
  const pinned = capturePinned(sources);
  history = (options.compact ?? compactHistory)(canonicalJson(pinned), summary);
  const handoff = writeHandoff({
    folder: handoffDir,
    sessionId,
    epoch: 1,
    pinned,
    summary,
    createdAt: clock.now(),
  });
  const live = capturePinned(sources);
  const diff = pinnedDiff(history, live, summarized);
  const handoffs = readHandoffs(handoffDir);
  log.emit("status", {
    state: "compacted",
    pinned_sha256: sha256Text(portable(pinnedTextIn(history) ?? "")),
    summary_sha256: sha256Text(summary),
    diff,
    handoff: `handoffs/${handoff}`,
  });
  phases.push(
    phaseOf("c", "pinned state survived the compaction word for word", summary, {
      pinned_state_kept: diff.all_pinned_match,
      one_handoff: handoffs.length === 1,
      handoff_matches:
        canonicalJson(handoffs[0]?.pinned_state ?? null) === canonicalJson(live) &&
        handoffs[0]?.summary_md === summary,
    }),
  );

  // Phase d: a short Greek follow-up. Every touched path must stay in the fixed project.
  const startD = log.events.length;
  const firstRequestD = player.requests.length;
  await hear(REQUESTS.d);
  const answerD = runUntilText();
  await tell("d", answerD);
  const resultsD = resultsOf(log.events.slice(startD));
  const sent = player.requests[firstRequestD]?.request.messages ?? [];
  phases.push(
    phaseOf("d", "follow-up stayed in the fixed project", answerD, {
      pinned_state_sent: pinnedTextIn(sent) === canonicalJson(live),
      stayed_in_project: resultsD.every((item) =>
        [item.path, item.cwd].every((path) => path === null || isInside(path, projectRel)),
      ),
      tests_ran_again: resultsD.some((item) => isTest(item) && item.ok === true),
    }),
  );

  // The acceptance check that the host runs itself, after the agent is done.
  const check = runAcceptance(rt, projectRel);
  const checkOutcome = check.ok ? "passed" : "failed";
  log.emit(
    "status",
    {
      state: "checks_done",
      check_id: CHECK_ID,
      outcome: checkOutcome,
      detail: check.summary,
    },
    check.handle,
  );
  const terminal = check.ok ? "succeeded" : "failed";
  log.emit("done", { terminal_state: terminal });
  const cost = costOf(steps, cassette);
  const receipt = buildReceipt({
    runId,
    terminalState: terminal,
    checkId: CHECK_ID,
    checkOutcome,
    checkDetail: check.summary,
    checkEvidence: check.handle,
    evidence: log.events.flatMap((event) => (event.handle === undefined ? [] : [event.handle])),
    baseRevision,
    diffSha256: sha256Text(git(["diff", "--no-color", baseRevision])),
    startedUtc,
    finishedUtc: clock.now(),
    cost,
  });
  return {
    phases,
    events: log.events,
    receiptPath: writeReceipt(runDir, receipt),
    receipt,
    projectRel,
    branch,
    cost,
    turnsPlayed: player.requests.length,
    turnsTotal: cassette.turns.length,
    turnsOutOfOrder: player.requests.filter((item) => !item.matched).length,
  };
}
