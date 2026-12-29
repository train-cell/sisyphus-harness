/** Where the first screen has its words from: files that are read at once, and the kernel, which is asked after the screen is there. */
import { KernelCounter } from "@harness/context";
import { listHooks } from "@harness/hooks";
import { readOwn, readProject } from "@harness/importers";
import {
  type ApprovalQuestion,
  BRAND,
  type KernelClient,
  type RunSummary,
} from "@harness/protocol";
import type { Preference } from "@harness/router";
import { type Persona, readPersona } from "../art/persona.ts";
import { messageOf } from "../cause.ts";
import { COMMANDS } from "../commands.ts";
import type { Lasting } from "../daemon/view.ts";
import { UsageError } from "../errors.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { readModels } from "../models/settings.ts";
import { isNameOfOurs, liveParts } from "../parts/in-use.ts";
import { isNoTask } from "../runs.ts";
import type { Receipt } from "../show/receipt.ts";
import type { Caps } from "../work/budget.ts";
import type { Mode } from "../work/contract.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { type ChosenModel, chooseModel, mustBeUsable } from "../work/provider.ts";

export interface KernelFacts {
  readonly version: string;
  /** Why Ring 0 is not sealed, or null when it is. */
  readonly unsealed: string | null;
  readonly isEvolving: boolean;
  readonly isGrowing: boolean;
  /** Everything that waits for the person, of every project. */
  readonly questions: readonly ApprovalQuestion[];
  /** Runs of this project that have not ended. */
  readonly open: readonly RunSummary[];
  readonly last: { readonly run: RunSummary; readonly receipt: Receipt | null } | null;
  /** How far the counts were from what the server said, as a part of one. Null: nobody has compared them. */
  readonly countingError: number | null;
  /** How many plugins are in use, without the rules and settings that the harness writes for itself. */
  readonly plugins: number;
  /** The jobs, the program that stays at work, and the channel. */
  readonly lasting: Lasting;
}

export interface Facts {
  /** Null in a folder with many projects. */
  readonly project: FoundProject | null;
  readonly projectProblem: string | null;
  readonly model: ChosenModel | null;
  readonly modelProblem: string | null;
  /** What the settings of the person say about cost and care. */
  readonly preference: Preference;
  readonly mode: Mode;
  /** The places that the next task may change. */
  readonly scope: readonly string[];
  readonly caps: Caps;
  readonly skills: number;
  readonly commands: number;
  readonly hooks: { readonly approved: number; readonly all: number };
  readonly persona: Persona | null;
  readonly isBackground: boolean;
  /** How to see it work without a model, when that is there. */
  readonly demo: string | null;
  /** Null: none was started, because nothing needs it. `Error`: it did not answer. */
  readonly kernel: KernelFacts | "asking" | Error | null;
}

export type FileFacts = Omit<Facts, "mode" | "scope" | "caps" | "isBackground" | "kernel">;

/** How many hooks of these folders the owner has approved, and how many there are. */
export async function hookCount(
  appHome: string,
  folders: readonly string[],
): Promise<Facts["hooks"]> {
  const hooks = await listHooks({ appHome, folders: [...folders] });
  return { approved: hooks.filter(({ state }) => state === "ready").length, all: hooks.length };
}

export async function fileFacts(
  { env, cwd }: Pick<Io, "env" | "cwd">,
  appHome: string,
  wanted: { readonly folder: string | undefined; readonly model: string | undefined },
  /** The folders of hooks to count: the owner's, and the live ones when the kernel has written them (see hookFoldersLive). */
  folders: readonly string[],
): Promise<FileFacts> {
  const [project, model, own, hooks, persona] = await Promise.all([
    orWhy(() => projectAt(wanted.folder ?? cwd, env)),
    orWhy(async () => {
      const found = chooseModel(await readModels(appHome), wanted.model);
      // A model that nobody can ask is found out before the first task.
      mustBeUsable(found);
      return found;
    }),
    readOwn(appHome),
    hookCount(appHome, folders),
    readPersona(appHome),
  ]);
  // What is wrong with the file is said beside the model.
  const settings = await orWhy(() => readModels(appHome));
  const setup = project.value === null ? null : await readProject(project.value.ref.root);
  const found = [own, ...(setup === null ? [] : [setup])];
  return {
    project: project.value,
    projectProblem: project.why,
    model: model.value,
    modelProblem: model.why,
    preference: settings.value?.routing?.prefer ?? "balanced",
    skills: found.reduce((sum, { skills }) => sum + skills.length, 0),
    commands: found.reduce((sum, { commands }) => sum + commands.length, 0),
    hooks,
    persona,
    demo: COMMANDS.some(({ name }) => name === "demo") ? `${BRAND.command} demo --offline` : null,
  };
}

/** What a person can put right is a part of the first screen. Everything else is an error. */
async function orWhy<T>(act: () => Promise<T>): Promise<{ value: T | null; why: string | null }> {
  try {
    return { value: await act(), why: null };
  } catch (error) {
    if (error instanceof UsageError || (error as { code?: unknown }).code === "ERR_UNAVAILABLE")
      return { value: null, why: messageOf(error) };
    throw error;
  }
}

export async function kernelFacts(
  kernel: Pick<KernelDoor, "owner" | "system" | "appHome">,
  given: { readonly projectId: string | null; readonly modelId: string | null },
): Promise<KernelFacts> {
  const [system, owner] = await Promise.all([kernel.system(), kernel.owner()]);
  // The screen is there already. What it needs for this is not loaded before that.
  const { lastingOf } = await import("../daemon/view.ts");
  const of = given.projectId === null ? {} : { project_id: given.projectId };
  const [health, switches, asked, open, recent, counting, live, lasting] = await Promise.all([
    system.call("kernel.health", {}),
    owner.call("guards.killswitch_status", {}),
    owner.call("trust.approval_list", {}),
    system.call("run.list", { ...of, open: true, limit: 50 }),
    system.call("run.list", { ...of, limit: 50 }),
    given.modelId === null ? null : new KernelCounter(system, given.modelId).profile(),
    liveParts(system),
    lastingOf({ owner, system, appHome: kernel.appHome }),
  ]);
  return {
    version: health.server_version,
    unsealed: switches.autopromote.unsealed,
    isEvolving: switches.evolution_enabled,
    isGrowing: switches.growth_enabled,
    questions: asked.questions,
    open: open.runs.filter(isOfPerson),
    last: await lastOf(system, recent.runs),
    countingError: counting?.profile.observed_drift_mape ?? null,
    plugins: [...live.keys()].filter((id) => !isNameOfOurs(id)).length,
    lasting,
  };
}

const isOfPerson = ({ origin_id }: RunSummary): boolean => origin_id === "user";

async function lastOf(
  system: KernelClient,
  runs: readonly RunSummary[],
): Promise<KernelFacts["last"]> {
  const run = runs.find((one) => isOfPerson(one) && !isNoTask(one) && ENDED.has(one.state));
  if (run === undefined) return null;
  const { receipt } = await system.call("run.receipt", { run_id: run.run_id });
  return { run, receipt };
}

const ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);
