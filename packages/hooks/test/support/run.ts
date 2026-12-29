/**
 * A whole run with hooks, put together as the program does it (`packages/cli/src/work/assemble.ts`): the loop of the runtime, the tools, the
 * record and the sandbox of the real kernel, and hooks as real scripts. Only the model is scripted, behind a real server.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { ContractTypes } from "@harness/protocol";
import { KernelRunStore, type RunDeps, type RunGrant, type TaskContract } from "@harness/runtime";
import { eventsOf, takeOver } from "../../../runtime/test/support/kernel-run.ts";
import {
  closeReplays,
  replay,
  says,
  testModel,
  text,
} from "../../../runtime/test/support/replay.ts";
import { KernelTools } from "../../../tools/src/kernel/access.ts";
import { ToolRegistry } from "../../../tools/src/registry.ts";
import { RunTools, type RunToolsOptions } from "../../../tools/src/run/run-tools.ts";
import { ALL_OFF } from "../../../tools/src/settings.ts";
import { checksOf, commandCheck } from "../../../tools/test/support/checks.ts";
import {
  type KernelWorld,
  kernelWorld,
  onClose,
} from "../../../tools/test/support/kernel-world.ts";
import type { OwnerRules } from "../../../tools/test/support/rules.ts";
import type { Hold, WorkerOrder } from "../../../tools/test/support/worker-program.ts";
import { removeFolders as removeWorlds } from "../../../tools/test/support/world.ts";
import type { RunHooksOptions } from "../../src/hooks.ts";
import { type HookedResult, type HookedRunOptions, runWithHooks } from "../../src/run.ts";
import { toolHooks, withHooks } from "../../src/tools.ts";
import { removeFolders } from "./folder.ts";
import { closeWatched, hooksOf, type TestHook, type TestHooks } from "./world.ts";

export const END = says(text("Έτοιμο."));
const WORKER = fileURLToPath(
  new URL("../../../tools/test/support/worker-program.ts", import.meta.url),
);

export interface Given {
  readonly turns?: unknown[];
  readonly contract?: Partial<TaskContract>;
  readonly files?: Readonly<Record<string, string>>;
  readonly deps?: Partial<RunDeps>;
  /** So many tokens the model reads at once, where the usual window is too small for what a test sends. */
  readonly contextWindow?: number;
  readonly options?: Partial<HookedRunOptions>;
  readonly hooks?: Partial<RunHooksOptions>;
  readonly tools?: Partial<RunToolsOptions>;
  /** The rules of the owner, from before the hooks were approved. */
  readonly rules?: (rules: OwnerRules) => void;
  /** Another worker had this run before, and was killed here. */
  readonly killedAt?: Hold;
  /** The model of that worker says this. */
  readonly before?: unknown[];
  /** `toolHooks` is the way of the program, and `withHooks` the one for a host that knows no hooks. */
  readonly way?: "toolHooks" | "withHooks";
  /** Right before the run begins, with everything that takes part in it. */
  readonly prepare?: (parts: Parts) => void;
}

export interface Parts extends TestHooks {
  readonly at: KernelWorld;
  readonly store: KernelRunStore;
  readonly tools: RunTools;
}

export interface Hooked extends Parts {
  readonly result: HookedResult;
  /** What the model was sent. */
  readonly bodies: readonly string[];
  readonly events: readonly ContractTypes["HookEvent"][];
  /** The payloads of one type or phase, from the record of the kernel. */
  payloads(kind: string): Promise<Record<string, unknown>[]>;
}

/** Ends everything of a test: the hooks, the model, the runs and their kernels, and then the folders. */
export async function endRuns(): Promise<void> {
  closeWatched();
  await closeReplays();
  await removeWorlds();
  removeFolders();
}

const FILES = { "note.md": "παλιό κείμενο" };

/** A run in the kernel that nobody works on, for hooks that a test asks by itself. */
export const standing = (): Promise<KernelWorld> => kernelWorld(FILES, {}, { isLeft: true });

export async function hooked(all: readonly TestHook[], given: Given = {}): Promise<Hooked> {
  const { files = FILES, contract: extra, killedAt, way = "toolHooks" } = given;
  const base = { acceptance_checks: [commandCheck("cat note.md")], ...extra };
  const at = await kernelWorld(files, base, { isLeft: true });
  const { home, contract, system } = at;
  given.rules?.(at.rules);
  const { run_id } = contract;
  const grant =
    killedAt === undefined
      ? at.grant
      : await lostTo(at, { killedAt, turns: given.before ?? [END], run_id });
  const store = await KernelRunStore.connect({ appHome: home, grant });
  onClose(() => store.close());
  const kernel = await KernelTools.connect({ appHome: home, run: grant.run });
  onClose(async () => kernel.close());
  const { clock } = given.deps ?? {};
  const registry = new ToolRegistry();
  const test = await hooksOf(
    { home, grant, registry, ...(clock === undefined ? {} : { clock }) },
    all,
    given.hooks,
  );
  const tools = new RunTools({
    ...{ contract, kernel, record: store, registry, settings: ALL_OFF },
    ...(way === "toolHooks" ? { hooks: toolHooks(test.hooks) } : {}),
    ...given.tools,
  });
  onClose(async () => tools.close());
  const { contextWindow = testModel.contextWindow } = given;
  const { adapter, bodies } = await replay("openai", given.turns ?? [END], {
    models: [{ ...testModel, contextWindow }],
  });
  const parts: Parts = { ...test, at, store, tools };
  given.prepare?.(parts);
  const deps: RunDeps = {
    ...{ provider: adapter, modelId: "replay-model", systemPrompt: "Είσαι βοηθός." },
    ...{ host: tools, gate: tools, store, checks: checksOf(contract, kernel) },
    ...given.deps,
  };
  const { asker } = given.options ?? {};
  const result = await runWithHooks(
    contract,
    way === "toolHooks" ? deps : { ...deps, ...withHooks(tools, tools, test.hooks, asker) },
    { hooks: test.hooks, aroundTools: false, ...given.options },
  );
  return {
    ...{ ...parts, result, bodies },
    events: test.runner.asked.map(({ input }) => input.event),
    payloads: async (kind) =>
      (await eventsOf(system, run_id))
        .map(({ event_type, payload }) => [event_type, payload as Record<string, unknown>] as const)
        .filter(([type, payload]) => type === kind || payload.phase === kind)
        .map(([, payload]) => payload),
  };
}

/** Another worker, a program of its own, takes the run as far as this place. There it is killed, and the kernel gives the run to us. */
async function lostTo(
  { home, contract, grant, system }: KernelWorld,
  { killedAt, turns, run_id }: { killedAt: Hold; turns: unknown[]; run_id: string },
): Promise<RunGrant> {
  const { server } = await replay("openai", turns);
  const order: WorkerOrder = {
    ...{ appHome: home, contract, grant, modelUrl: server.url, holdAt: killedAt },
  };
  const child = spawn(process.execPath, [WORKER], { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.end(JSON.stringify(order));
  await once(createInterface({ input: child.stdout }), "line");
  child.kill("SIGKILL");
  if (child.signalCode === null) await once(child, "exit");
  return takeOver(system, run_id);
}
