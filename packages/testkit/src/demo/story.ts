/**
 * The P0 story (plan H14:P0) played by the replay agent in a synthetic world. Four phases:
 * a) a Greek request that fits two projects → nothing is touched, both are listed, the agent asks;
 * b) the user names one → the contract is fixed, the test fails, one edit, the test passes;
 * c) a forced compaction → the pinned state (H6) survives word for word, one handoff file is written;
 * d) a short Greek follow-up → it stays in the project. The host then runs the acceptance check.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, type ContractTypes, canonicalJson } from "@harness/protocol";
import { TestkitError } from "../errors.ts";
import type { Cassette } from "../replay/cassette.ts";
import { message, type NeutralMessage } from "../replay/neutral.ts";
import { ReplayPlayer } from "../replay/player.ts";
import type { Counts } from "../replay/usage.ts";
import type { SyntheticWorld } from "../world/world.ts";
import { type AgentStep, playStep } from "./agent.ts";
import type { Clock } from "./clock.ts";
import { buildContract, type TaskContract } from "./contract.ts";
import { buildReceipt, type CostUnits, writeReceipt } from "./receipt.ts";
import { createRunLog, type RunEvent } from "./run-log.ts";
import { sameTree, sha256Text, snapshotTree } from "./snapshot.ts";
import { PINNED_HEADER, pinnedSha256, pinnedStateOf, pinnedText } from "./state.ts";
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
/** A question ends with the Greek question mark (U+037E) or the ASCII one. */
const QUESTION = /[?\u037e]/;

export interface PhaseResult {
  id: "a" | "b" | "c" | "d";
  title: string;
  ok: boolean;
  answer: string;
}

export interface StoryOptions {
  cassette: Cassette;
  world: SyntheticWorld;
  runDir: string;
  clock: Clock;
  runId: string;
  sessionId: string;
}

export interface StoryResult {
  phases: PhaseResult[];
  events: RunEvent[];
  receiptPath: string;
  receipt: ContractTypes["ResultReceipt"];
  projectRel: string;
  branch: string;
  checkDetail: string;
  cost: CostUnits;
  turnsPlayed: number;
  turnsTotal: number;
  /** Turns that played although their `when` did not hold: the script diverged from the story. */
  turnsOutOfOrder: number;
}

function git(world: SyntheticWorld, cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: world.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function payloadOf(event: RunEvent): Record<string, unknown> {
  return event.payload as Record<string, unknown>;
}

function insideProject(rel: unknown, projectRel: string): boolean {
  return typeof rel === "string" && (rel === projectRel || rel.startsWith(`${projectRel}/`));
}

function costOf(steps: AgentStep[], cassette: Cassette): CostUnits {
  const total = (pick: (counts: Counts) => number | null): number | null => {
    let sum = 0;
    for (const step of steps) {
      if (step.usage === null) return null;
      const value = pick(step.usage);
      if (value === null) return null;
      sum += value;
    }
    return sum;
  };
  const fresh = total((counts) => counts.inputFresh);
  const cached = total((counts) => counts.inputCached);
  const output = total((counts) => counts.output);
  const price = cassette.price;
  if (price === null) return { fresh, cached, output, usd: null, source: "local_unpriced" };
  const usd =
    fresh === null || cached === null || output === null
      ? null
      : Math.round(
          ((fresh * price.inputPerMtok +
            cached * price.cachedInputPerMtok +
            output * price.outputPerMtok) /
            1e6) *
            1e6,
        ) / 1e6;
  return { fresh, cached, output, usd, source: "dated_price_table" };
}

export function runStory(options: StoryOptions): StoryResult {
  const { cassette, world, runDir, clock, runId, sessionId } = options;
  mkdirSync(runDir, { recursive: true });
  const log = createRunLog({ runId, sessionId, clock, file: join(runDir, "events.jsonl") });
  const rt = createRuntime({ home: world.home, env: world.env, runDir, runId });
  const player = new ReplayPlayer(cassette);
  const model = cassette.model.id;
  const history: NeutralMessage[] = [];
  const steps: AgentStep[] = [];
  const phases: PhaseResult[] = [];
  const startedUtc = clock.now();

  const execute = (call: ToolCall): ToolOutcome => {
    log.emit("tool_start", { tool: call.name, call_id: call.id });
    const outcome = executeTool(call, rt);
    log.emit(
      "tool_result",
      {
        tool: call.name,
        call_id: call.id,
        ok: outcome.ok,
        text: outcome.text,
        path: outcome.path,
        cwd: outcome.cwd,
      },
      outcome.handle ?? undefined,
    );
    return outcome;
  };

  /** Plays agent turns until one answers with text only. Tool calls are run and their results kept. */
  const runUntilText = (): string => {
    for (let count = 0; count < MAX_STEPS_PER_REQUEST; count += 1) {
      const step = playStep(player, model, history);
      steps.push(step);
      if (step.calls.length === 0) {
        history.push(message("assistant", step.text));
        return step.text;
      }
      history.push(message("assistant", step.text, { toolCalls: step.calls }));
      for (const call of step.calls) {
        const outcome = execute(call);
        history.push(message("tool", outcome.text, { toolCallId: call.id, toolName: call.name }));
      }
    }
    throw new TestkitError(
      "ERR_DEMO_LOOP",
      `the agent asked for more than ${MAX_STEPS_PER_REQUEST} steps for one request`,
    );
  };

  // Phase a: the request fits two projects. Nothing may change, and the answer lists both and asks.
  const candidates = findProjects(world.home, "notes-api");
  const beforeA = snapshotTree(world.home, [BRAND.homeDir]);
  history.push(message("user", REQUESTS.a));
  const answerA = runUntilText();
  const afterA = snapshotTree(world.home, [BRAND.homeDir]);
  phases.push({
    id: "a",
    title: "no file touched, both projects listed, agent asks",
    ok:
      sameTree(beforeA, afterA) &&
      candidates.length === 2 &&
      candidates.every((rel) => answerA.includes(rel)) &&
      QUESTION.test(answerA),
    answer: answerA,
  });

  // Phase b: the user names one project. The host fixes the contract, then the agent works.
  const chosen = candidates.filter((rel) => REQUESTS.b.includes(rel));
  if (chosen.length !== 1)
    throw new TestkitError("ERR_DEMO_CHOICE", "the user's answer must name exactly one candidate");
  const projectRel = chosen[0] ?? "";
  const projectRoot = join(world.home, projectRel);
  const branch = git(world, projectRoot, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const baseRevision = git(world, projectRoot, ["rev-parse", "HEAD"]).trim();
  const contract: TaskContract = buildContract({
    runId,
    sessionId,
    projectId: `proj-${projectRel.replace("/", "-")}`,
    displayName: projectRel,
    root: projectRoot,
    baseRevision,
    goal: REQUESTS.a,
  });
  const portable = { ...contract, project: { ...contract.project, root: projectRel } };
  writeFileSync(join(runDir, "contract.json"), `${canonicalJson(contract)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
  rt.projectRel = projectRel;
  log.emit("status", {
    state: "contract_fixed",
    project_rel: projectRel,
    branch,
    contract_revision: contract.contract_revision,
    contract_sha256: sha256Text(canonicalJson(portable)),
  });
  const startB = log.events.length;
  history.push(message("user", REQUESTS.b));
  const answerB = runUntilText();
  const resultsB = log.events
    .slice(startB)
    .filter((event) => event.event_type === "tool_result")
    .map(payloadOf);
  const testsB = resultsB.filter((item) => item.tool === "run_tests");
  const editsB = resultsB.filter(
    (item) => item.tool === "edit_file" && item.ok === true && insideProject(item.path, projectRel),
  );
  phases.push({
    id: "b",
    title: "contract fixed, test failed, one edit, test passed",
    ok:
      testsB.length >= 2 &&
      testsB[0]?.ok === false &&
      testsB[testsB.length - 1]?.ok === true &&
      editsB.length === 1,
    answer: answerB,
  });

  // Phase c: a forced compaction. The pinned state is written, pinned first, and checked after.
  const pinned = pinnedText(pinnedStateOf(contract, projectRel, branch));
  const pinnedHash = pinnedSha256(pinned);
  history.push(message("user", REQUESTS.summary));
  const summaryStep = playStep(player, model, history);
  steps.push(summaryStep);
  if (summaryStep.calls.length > 0)
    throw new TestkitError("ERR_DEMO_SUMMARY", "the summary request must not call tools");
  const summary = summaryStep.text;
  history.length = 0;
  history.push(message("system", `${PINNED_HEADER}${pinned}`));
  history.push(message("assistant", summary));
  const reread = history[0]?.text ?? "";
  const survived =
    reread === `${PINNED_HEADER}${pinned}` &&
    sha256Text(reread.slice(PINNED_HEADER.length)) === pinnedHash;
  const handoffDir = join(world.appHome, "handoffs");
  mkdirSync(handoffDir, { recursive: true });
  writeFileSync(
    join(handoffDir, "compaction-1.json"),
    `${JSON.stringify({ pinned_sha256: pinnedHash, summary_sha256: sha256Text(summary), pinned, summary }, null, 2)}\n`,
    { encoding: "utf8", flag: "wx" },
  );
  log.emit("status", {
    state: "compacted",
    pinned_sha256: pinnedHash,
    summary_sha256: sha256Text(summary),
    pinned_survived: survived,
    handoff: "handoffs/compaction-1.json",
  });
  phases.push({
    id: "c",
    title: "pinned state survived the compaction word for word",
    ok: survived,
    answer: summary,
  });

  // Phase d: a short Greek follow-up. Every touched path must stay in the fixed project.
  const startD = log.events.length;
  history.push(message("user", REQUESTS.d));
  const answerD = runUntilText();
  const touchedD = log.events
    .slice(startD)
    .filter((event) => event.event_type === "tool_result")
    .map(payloadOf);
  const stayed = touchedD.every(
    (item) =>
      (item.path === null || insideProject(item.path, projectRel)) &&
      (item.cwd === null || insideProject(item.cwd, projectRel)),
  );
  phases.push({
    id: "d",
    title: "follow-up stayed in the fixed project",
    ok: stayed && touchedD.some((item) => item.tool === "run_tests"),
    answer: answerD,
  });

  // The acceptance check that the host runs itself, after the agent is done.
  const check = runAcceptance(rt, projectRel);
  const checkOutcome = check.ok ? "passed" : "failed";
  log.emit("status", {
    state: "checks_done",
    check_id: "chk-1",
    outcome: checkOutcome,
    detail: check.summary,
  });
  const terminal = check.ok ? "succeeded" : "failed";
  log.emit("done", { terminal_state: terminal });
  const diff = git(world, projectRoot, ["diff", "--no-color"]);
  const evidence = log.events.flatMap((event) =>
    event.handle === undefined ? [] : [event.handle],
  );
  const cost = costOf(steps, cassette);
  const receipt = buildReceipt({
    runId,
    terminalState: terminal,
    checkId: "chk-1",
    checkOutcome,
    checkDetail: check.summary,
    checkEvidence: check.handle,
    evidence,
    baseRevision,
    diffSha256: sha256Text(diff),
    startedUtc,
    finishedUtc: clock.now(),
    cost,
  });
  const receiptPath = writeReceipt(runDir, receipt);
  return {
    phases,
    events: log.events,
    receiptPath,
    receipt,
    projectRel,
    branch,
    checkDetail: check.summary,
    cost,
    turnsPlayed: player.requests.length,
    turnsTotal: cassette.turns.length,
    turnsOutOfOrder: player.requests.filter((item) => !item.matched).length,
  };
}
