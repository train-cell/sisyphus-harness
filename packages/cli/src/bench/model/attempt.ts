/**
 * One exercise as a real run of the harness (plan Appendix J2): its own small project, its own conversation, the tools, the sandbox and
 * the loop that every run has. Nobody sits there, so a question is a refusal, and no hook, server, skill or word of the person is in it.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { ContractTypes, Exercise, KernelClient } from "@harness/protocol";
import type { EditFormat } from "@harness/router";
import type { ProviderAdapter, TaskContract } from "@harness/runtime";
import type { Look } from "../../show/look.ts";
import { work } from "../../work/assemble.ts";
import { newRunId } from "../../work/begin.ts";
import type { KnownModel } from "../../work/provider.ts";
import type { Workshop } from "../hardware/workshop.ts";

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
  /** An exercise, when nothing else is said. */
  readonly kind?: Kind;
}

/** What a run of the harness itself is for, and what the model may use in it. */
export interface Kind {
  readonly project_id: string;
  readonly title: string;
  readonly mode: TaskContract["mode"];
  readonly tools: TaskContract["tool_classes"];
  /** For what the run works, when its session does not say it. */
  readonly origin_id?: ContractTypes["OriginId"];
  /** What happens to the work after the run. */
  readonly judged: { readonly by: string; readonly how: string; readonly question: string };
}

/** What a model gets to do. */
export type Task = Pick<Exercise, "prompt" | "files">;

export interface Attempted {
  readonly runId: string;
  readonly usage: Usage;
  /** The limit of the person that ended the run, in words, or null. Whether the end was the doing of the model is said by the kernel. */
  readonly stoppedBy: string | null;
}

/** Something else than the model ended the run: its server, a limit of the person, the computer. That proves nothing. */
export class BrokenOff extends Error {
  readonly code = "ERR_BENCH_BROKEN_OFF";
}

/** A limit of the person: no further run may begin. */
export class LimitReached extends BrokenOff {}

const NOTHING = { instructions: [], skills: [], commands: [], servers: [], notes: [] };
const EXERCISE: Kind = {
  project_id: "model-measurement",
  title: "Exercise",
  mode: "sandbox_eval",
  tools: ["read", "search", "session", "shell", "code", "edit", "write", "test"],
  judged: { by: "examiner", how: "The work is judged after the run", question: "Is it right?" },
};
export const NO_MONEY = "the money that you have allowed is used up";
/** A model that goes in circles has more turns than this only when nothing else has stopped it. */
const MOST_TURNS = 60;
export async function attempt(
  bench: Bench,
  task: Task,
  limits: Limits,
  { kind = EXERCISE, ...options }: Options = {},
): Promise<Attempted> {
  const { appHome, system, model, workshop, signal, look } = bench;
  signal.throwIfAborted();
  const runId = newRunId();
  const root = await projectOf(workshop, runId, task, signal);
  const base = (await workshop.run("git", ["-C", root, "rev-parse", "HEAD"], signal)).out.trim();
  const { session_id } = await system.call("ledger.session_create", {
    surface: "eval",
    mode: kind.mode,
    model_profile: model.name,
    project_id: kind.project_id,
    repo_root: root,
  });
  const contract: TaskContract = {
    run_id: runId,
    session_id,
    project: { project_id: kind.project_id, root, display_name: kind.title },
    base_revision: base,
    contract_revision: 1,
    goal: task.prompt,
    acceptance_checks: [
      {
        check_id: kind.judged.by,
        kind: "person",
        description: kind.judged.how,
        target: kind.judged.question,
        required: false,
      },
    ],
    mode: kind.mode,
    editable_scope: kind.mode === "ask" ? [] : ["."],
    tool_classes: kind.tools,
    privacy: model.privacy,
    caps: {
      max_tokens: limits.token_limit,
      max_turns: MOST_TURNS,
      max_wall_ms: limits.time_limit_s * 1_000,
      ...(limits.cost === null ? {} : { max_cost_usd: limits.cost }),
    },
  };
  const { origin_id } = kind;
  const grant = await system.call("run.submit", {
    ...{ contract, command_id: runId },
    ...(origin_id === undefined ? {} : { origin_id }),
  });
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
      const { phase, limit: told } = seen.event.payload as { phase?: unknown; limit?: unknown };
      if (phase === "no_budget") limit = String(told);
    },
    ...options,
  }).catch(async (error: unknown) => {
    await endRun(system, runId);
    throw error;
  });
  signal.throwIfAborted();
  const { state_reason, usage } = done.receipt;
  return { runId, usage, stoppedBy: limitOf(state_reason, limit) };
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

function limitOf(reason: string | undefined, limit: string | null): string | null {
  if (reason === "cost_limit") return NO_MONEY;
  if (reason !== "budget_limit" || limit === null) return null;
  return `a limit in config/limits.json stopped the measurement: ${limit}`;
}

/** The files of the exercise with one commit, as in every project. */
async function projectOf(
  workshop: Workshop,
  name: string,
  { files }: Task,
  signal: AbortSignal,
): Promise<string> {
  const folder = join(workshop.folder, name);
  mkdirSync(folder, { mode: 0o700 });
  const root = realpathSync(folder);
  for (const { path, text } of files) {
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
