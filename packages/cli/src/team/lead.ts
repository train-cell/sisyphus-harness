/**
 * A task that several agents do (plan §8.3). This run asks no model itself. It leads the runs below it, joins what they give, runs the checks
 * of the task over the whole, and has one receipt for all of them.
 */
import { gitIn, readGit } from "@harness/context";
import {
  type Changes,
  changesIn,
  MixedHands,
  ORCHESTRATION_FLAGS,
  orchestrate,
  type Plan,
  Stage,
  type WayChoice,
} from "@harness/orchestrator";
import { BRAND, type ContractTypes, KernelClient } from "@harness/protocol";
import { hasRecipes } from "@harness/router";
import {
  type JsonRecord,
  KernelRunStore,
  type TaskContract,
  totalUse,
  type Usage,
} from "@harness/runtime";
import { KernelTools } from "@harness/tools";
import { NotAvailable } from "../errors.ts";
import { RunApprover } from "../work/approver.ts";
import { Opened, type WorkOptions, type WorkResult } from "../work/assemble.ts";
import type { Job } from "../work/begin.ts";
import { CommandChecks } from "../work/checks.ts";
import { storedFlags } from "../work/flags.ts";
import type { Setup } from "../work/story.ts";
import { Triage } from "../work/triage.ts";
import { ExternalHands } from "./external-hands.ts";
import { HelperGuard } from "./guard.ts";
import { KernelHands } from "./hands.ts";
import { agentsFor, placesAt, Rooms } from "./room-for.ts";
import { inTurn } from "./sitting.ts";
import { needsParts } from "./ways.ts";

type Run = ContractTypes["Run"];
type System = Pick<KernelClient, "call">;

export interface LeadOptions {
  /** As one agent would get it. */
  readonly work: WorkOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Null when somebody goes on with a task that another program has left. Its record says how. */
  readonly given: { readonly plan: Plan; readonly choice: WayChoice } | null;
  readonly planner: string;
  readonly route?: Job["route"];
}

export async function lead(options: LeadOptions): Promise<WorkResult> {
  const opened = new Opened();
  try {
    return await joined(options, opened);
  } finally {
    await opened.close();
  }
}

async function joined(options: LeadOptions, opened: Opened): Promise<WorkResult> {
  const { work, env, given, planner, route } = options;
  const { appHome, own, hookFolders, preference, parts, history } = work;
  // Everybody who asks for this task shares one person.
  const asking = { ...work.asking, sitting: inTurn(work.asking.sitting) };
  const { grant, model, note, signal } = work;
  const { run } = grant;
  const { contract } = run;
  const close = (thing: { close(): unknown }) => thing.close();
  const system = opened.add(await KernelClient.connect({ appHome, as: "system" }), close);
  const rows = await storedFlags(system);
  const store = opened.add(await KernelRunStore.connect({ appHome, grant }), close);
  const kernel = opened.add(await KernelTools.connect({ appHome, run }), close);
  const tell = (event: Parameters<typeof store.append>[0]) => store.append(event);
  const approver = new RunApprover({ ...asking, system, run, note, tell });
  const changes = () => changedIn(contract);
  const checks = new CommandChecks({
    ...{ contract, kernel, approver },
    triage: hasRecipes(model.info.id, rows) ? new Triage(kernel, contract.project.root) : null,
    hasChanged: async () => ((await changes())?.files.length ?? 1) > 0,
  });
  const guard = opened.add(
    await HelperGuard.open({
      ...{ appHome, run, approver, flags: rows, folders: [...hookFolders] },
      ...{ modelId: model.info.id, providerId: model.provider.id },
      onProblem: ({ hook_id, text }) => note(`the hook ${hook_id}: ${text}`),
    }),
    close,
  );
  const rooms = new Rooms(system);
  const width = agentsFor(await placesAt(system, model));
  const setup: JsonRecord = { ...setupOf(work, planner), phase: "setup" };
  await store.append({ type: "status", payload: setup });
  let hands: KernelHands | null = null;
  let outside: ExternalHands | null = null;
  const result = await orchestrate(given, {
    ...{ contract, store, checks, changes, width, note, signal },
    command: (target, stop) =>
      checks.run(
        {
          ...{ check_id: "part", kind: "command", description: "The part is done" },
          ...{ target, required: true },
        },
        stop,
      ),
    stage: await stageOf(system, run, given?.choice.way ?? null),
    hands: ({ until }) => {
      hands = new KernelHands({
        around: {
          ...{ appHome, own, hookFolders, asking, note },
          ...(preference === undefined ? {} : { preference }),
          ...(parts === undefined ? {} : { parts }),
        },
        ...{ env, system, lead: run, worker: model.name, planner, until, guard, rooms, tell },
        talk: history?.entry ?? null,
        ...(route === undefined ? {} : { route }),
      });
      outside = new ExternalHands({
        ...{ around: { appHome, asking, note }, env, system, lead: run, until, guard, tell },
        ...{ modelId: model.info.id, own: hands },
      });
      return new MixedHands(hands, outside);
    },
    usage: async () => usageOf(system, run, hands?.receipts ?? new Map()),
  });
  // TypeScript does not see that `orchestrate` has called the function above.
  const [crew, others] = [hands as KernelHands | null, outside as ExternalHands | null];
  const flagsFired = {
    ...crew?.flagsFired,
    ...others?.flagsFired,
    ...(given === null || given.choice.way === "single"
      ? {}
      : { [ORCHESTRATION_FLAGS[given.choice.way].flag_id]: 1 }),
  };
  const unanswered = approver.unanswered + (crew?.unanswered ?? 0) + (others?.unanswered ?? 0);
  return { ...result, flagsFired, unanswered, refused: null };
}

/** What the project has now that it did not have when the task began. */
export async function changedIn({
  project,
  base_revision,
}: Pick<TaskContract, "project" | "base_revision">): Promise<Changes | null> {
  if (base_revision !== null && base_revision !== undefined)
    return changesIn(project.root, base_revision);
  const now = await readGit(gitIn(project.root));
  // Before the first commit there is nothing to compare with, but git knows which files are there.
  return now === null ? null : { files: now.changed, added: [], diff: "" };
}

/**
 * The copy in which the parts come together. It is cleaned again and again, so it has to be a copy that this program has made for this
 * conversation, and never the folder of a person.
 */
async function stageOf(system: System, run: Run, way: WayChoice["way"] | null) {
  const { session_id, contract } = run;
  const { root } = contract.project;
  const session = await system.call("ledger.session_get", { session_id });
  const { worktree_path, git_branch, repo_root } = session;
  const isOurs =
    worktree_path === root && repo_root !== root && git_branch?.startsWith(`${BRAND.command}/`);
  if (isOurs === true && git_branch !== null) return new Stage(root, git_branch);
  if (way !== null && needsParts(way))
    throw new NotAvailable(
      "parts of a task come together in a copy of the project, and there is none",
    );
  return null;
}

/** All runs below this one that have ended. What a run after this one uses is not a part of it. */
async function usageOf(
  system: System,
  { run_id, contract }: Run,
  known: ReadonlyMap<string, ContractTypes["ResultReceipt"]>,
): Promise<Usage> {
  const all = new Map(known);
  const above = new Set([run_id]);
  const { project_id } = contract.project;
  const { runs } = await system.call("run.list", { project_id, limit: 500 });
  // The oldest first, so that whoever took the work of an agent over comes after that agent.
  for (const one of runs.toReversed()) {
    if (one.parent_run_id === null || !above.has(one.parent_run_id)) continue;
    above.add(one.run_id);
    if (all.has(one.run_id)) continue;
    const { receipt } = await system.call("run.receipt", { run_id: one.run_id });
    if (receipt !== null) all.set(one.run_id, receipt);
  }
  return totalUse([...all.values()].map(({ usage }) => usage));
}

function setupOf({ model, own, setup }: WorkOptions, planner: string): JsonRecord {
  const said: Setup = {
    ...{ model: model.name, model_version: model.facts.version },
    ...{ model_quantization: model.facts.quantization, planner, is_local: model.isLocal },
    ...{ instructions: setup.instructions.map(({ path }) => path) },
    ...{ own_instructions: own.instructions.length, skills: [], tools: [], on_the_shelf: [] },
  };
  return { ...said };
}
