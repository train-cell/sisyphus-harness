/**
 * One exercise as a real run of the harness (plan Appendix J2): its own small project, its own conversation, the tools, the sandbox and
 * the loop that every run has. Nobody sits there, so a question is a refusal, and no hook, server, skill or word of the person is in it.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { EditFormat } from "@harness/router";
import type { ProviderAdapter, TaskContract } from "@harness/runtime";
import type { Look } from "../../show/look.ts";
import { work } from "../../work/assemble.ts";
import { newRunId } from "../../work/begin.ts";
import type { KnownModel } from "../../work/provider.ts";
import type { Workshop } from "../hardware/workshop.ts";
import type { Exercise, Work } from "./examiner.ts";

type Usage = ContractTypes["Usage"];

/** What the runs of a measurement have in common. */
export interface Bench {
  readonly appHome: string;
  readonly system: Pick<KernelClient, "call">;
  readonly model: KnownModel;
  readonly workshop: Workshop;
  readonly signal: AbortSignal;
  readonly look: Look;
}

export interface Limits {
  readonly time_limit_s: number;
  readonly token_limit: number;
  /** Dollars, or null for a model without a price. */
  readonly cost: number | null;
}

export interface Options {
  readonly around?: (provider: ProviderAdapter) => ProviderAdapter;
  readonly editFormat?: EditFormat;
}

export interface Attempted {
  readonly runId: string;
  readonly work: Work;
  readonly usage: Usage;
}

/** Something else than the model ended the run: its server, a limit of the person, the computer. That proves nothing. */
export class BrokenOff extends Error {
  readonly code = "ERR_BENCH_BROKEN_OFF";
}

const NOTHING = { instructions: [], skills: [], commands: [], servers: [], notes: [] };
const PROJECT = "model-measurement";
/** A model that goes in circles has more turns than this only when nothing else has stopped it. */
const MOST_TURNS = 60;
/** How a model itself can fail. No other end is its doing. */
const OWN_FAULTS = [
  "repeated_failure",
  "answers_refused",
  "answer_too_large",
  "token_limit",
  "turn_limit",
  "time_limit",
];

export async function attempt(
  bench: Bench,
  exercise: Exercise,
  limits: Limits,
  options: Options = {},
): Promise<Attempted> {
  const { appHome, system, model, workshop, signal, look } = bench;
  signal.throwIfAborted();
  const runId = newRunId();
  const root = await projectOf(workshop, runId, exercise, signal);
  const base = (await workshop.run("git", ["-C", root, "rev-parse", "HEAD"], signal)).out.trim();
  const { session_id } = await system.call("ledger.session_create", {
    surface: "eval",
    mode: "sandbox_eval",
    model_profile: model.name,
    project_id: PROJECT,
    repo_root: root,
  });
  const contract: TaskContract = {
    run_id: runId,
    session_id,
    project: { project_id: PROJECT, root, display_name: "Exercise" },
    base_revision: base,
    contract_revision: 1,
    goal: exercise.prompt,
    acceptance_checks: [
      {
        check_id: "examiner",
        kind: "person",
        description: "The work is judged after the run",
        target: "Is it right?",
        required: false,
      },
    ],
    mode: "sandbox_eval",
    editable_scope: ["."],
    tool_classes: ["read", "search", "session", "shell", "code", "edit", "write", "test"],
    privacy: model.privacy,
    caps: {
      max_tokens: limits.token_limit,
      max_turns: MOST_TURNS,
      max_wall_ms: limits.time_limit_s * 1_000,
      ...(limits.cost === null ? {} : { max_cost_usd: limits.cost }),
    },
  };
  const grant = await system.call("run.submit", { contract, command_id: runId });
  let callsTogether = 0;
  let limit: string | null = null;
  const done = await work({
    appHome,
    grant,
    model,
    setup: NOTHING,
    own: NOTHING,
    hookFolders: [],
    asking: {
      owner: () => Promise.reject(new TypeError("nobody answers in a measurement")),
      sitting: null,
      look,
      patienceMs: 0,
    },
    note: () => undefined,
    signal,
    observe: (seen) => {
      if (seen.kind !== "event") return;
      const { payload } = seen.event;
      const { phase, calls } = payload as { phase?: unknown; calls?: unknown };
      if (phase === "no_budget") limit = String((payload as { limit?: unknown }).limit);
      if (phase === "answer" && typeof calls === "number")
        callsTogether = Math.max(callsTogether, calls);
    },
    ...options,
  }).catch(async (error: unknown) => {
    await endRun(system, runId);
    throw error;
  });
  signal.throwIfAborted();
  const { receipt, answer } = done;
  const ended = endOf(receipt, limit);
  return {
    runId,
    work: { folder: root, finalText: answer, ended, callsTogether },
    usage: receipt.usage,
  };
}

/** The end of a run that nobody works on any more. Without it the run would wait for a worker, in a project that is gone. */
async function endRun(system: Bench["system"], run_id: string): Promise<void> {
  try {
    await system.call("run.cancel", {
      ...{ command_id: `end-${run_id}`, run_id, reason: "the measurement broke off" },
    });
  } catch {
    // intentionally ignored: it has ended already, or the kernel is gone, and the first failure says more
  }
}

function endOf(
  { terminal_state, state_reason }: ContractTypes["ResultReceipt"],
  limit: string | null,
): string {
  if (terminal_state === "succeeded") return "completed";
  const reason = state_reason ?? terminal_state;
  if (OWN_FAULTS.includes(reason)) return reason;
  if (limit !== null)
    throw new BrokenOff(`a limit in config/limits.json stopped the measurement: ${limit}`);
  throw new BrokenOff(
    reason === "cost_limit"
      ? "the money that you have allowed is used up"
      : `a run ended with ${reason}, and that was not the doing of the model`,
  );
}

/** The files of the exercise with one commit, as in every project. */
async function projectOf(
  workshop: Workshop,
  name: string,
  { files }: Exercise,
  signal: AbortSignal,
): Promise<string> {
  const folder = join(workshop.folder, name);
  mkdirSync(folder, { mode: 0o700 });
  const root = realpathSync(folder);
  for (const [path, text] of Object.entries(files)) {
    const place = join(root, path);
    if (!place.startsWith(root + sep)) throw new TypeError(`${path} leads out of the exercise`);
    mkdirSync(dirname(place), { recursive: true });
    writeFileSync(place, text);
  }
  const who = ["-c", "user.name=exercise", "-c", "user.email=exercise@localhost"];
  for (const words of [
    ["init", "--quiet", "-b", "main"],
    ["add", "--all"],
    [...who, "commit", "--quiet", "--message", "The exercise"],
  ])
    await workshop.run("git", ["-C", root, ...words], signal);
  return root;
}
