/** The tools over the real kernel: a home, a project, a run, and the steps of the runtime. */
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KernelClient, MethodResults } from "@harness/protocol";
import {
  KernelRunStore,
  type RunGrant,
  type TaskContract,
  type ToolHost,
  type ToolOutcome,
  type Values,
} from "@harness/runtime";
import {
  killKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelProxy, proxyTo } from "../../../runtime/test/support/kernel-proxy.ts";
import {
  eventsOf,
  type KernelHome,
  kernelHome,
  submit,
} from "../../../runtime/test/support/kernel-run.ts";
import { CodeIntel } from "../../src/code-intel/code-intel.ts";
import type { FormatName } from "../../src/code-intel/formats.ts";
import { CODE_SOURCE } from "../../src/code-intel/tools.ts";
import { KernelTools } from "../../src/kernel/access.ts";
import { ToolRegistry } from "../../src/registry.ts";
import { RunTools, type RunToolsOptions } from "../../src/run/run-tools.ts";
import { ALL_OFF } from "../../src/settings.ts";
import type { Tool } from "../../src/tool.ts";
import { contractFor, fill as write } from "./parts.ts";
import { OwnerRules } from "./rules.ts";
import { WatchedKernel } from "./watched-kernel.ts";

export interface KernelWorld {
  readonly home: string;
  readonly root: string;
  readonly system: KernelClient;
  readonly owner: KernelClient;
  readonly contract: TaskContract;
  readonly grant: RunGrant;
  readonly store: KernelRunStore;
  readonly kernel: WatchedKernel;
  /** The rule file of the owner of this kernel. */
  readonly rules: OwnerRules;
  readonly registry: ToolRegistry;
  readonly tools: RunTools;
  readonly code: CodeIntel | null;
  /** The run begins. A call does it by itself. */
  begin(): Promise<void>;
  /** One call of the model, with every step that the runtime makes. A part of another package can stand around the tools as `host`. */
  call(name: string, values: unknown, signal?: AbortSignal, host?: ToolHost): Promise<ToolOutcome>;
  /** The payloads of the events of one phase, from the record of the kernel. */
  events(phase: string): Promise<Record<string, unknown>[]>;
  /** What the run has changed or may have changed, by the record of the kernel. */
  effects(): Promise<MethodResults["run.review"]["effects"]>;
  /** The way of the tools to the kernel, for a run that has one that can be cut. */
  readonly way: KernelProxy | null;
  /** The program for code is gone from its place beside the kernel, as after a broken installation. */
  losesCodeProgram(): void;
  /** The kernel dies as in a crash, without a word to anybody, and another one takes its place. */
  crashKernel(): Promise<void>;
}

/** Everything but the run itself, which is a real one. */
export interface KernelWorldOptions
  extends Partial<Omit<RunToolsOptions, "contract" | "record" | "kernel" | "registry">> {
  /** Around the store that the tools write to. */
  readonly record?: (store: KernelRunStore) => RunToolsOptions["record"];
  /** Edits in this form, with the look after an edit and the tools for code. The settings are those of the owner. */
  readonly code?: { readonly format: FormatName; readonly settings?: (root: string) => object };
  readonly more?: readonly Tool[];
  /** The tools reach the kernel by a way that the test can cut and mend, although both live. */
  readonly hasWay?: boolean;
  /** This program does not work on the run and does not hold it: another program will. */
  readonly isLeft?: boolean;
  /** This kernel can lose its program for code: `losesCodeProgram`. */
  readonly canLose?: boolean;
  /** Fills the registry before the run begins, as a surface does with its servers. */
  readonly fill?: (parts: Filling) => Promise<Filled | undefined>;
}

/** What comes from the same source as the tools that filled the registry. */
export type Filled = Pick<RunToolsOptions, "editFormat" | "watch">;

export interface Filling {
  readonly home: string;
  readonly grant: RunGrant;
  readonly registry: ToolRegistry;
  readonly kernel: WatchedKernel;
  readonly rules: OwnerRules;
  readonly contract: TaskContract;
}

const open: (() => Promise<void>)[] = [];

/** Something else that ends with the world, before the kernel does. */
export const onClose = (close: () => Promise<void>): void => {
  open.push(close);
};

/** Ends everything that a test has started, the last thing first. A kernel ends before its folder goes away. */
export async function closeKernelWorlds(): Promise<void> {
  for (const close of open.splice(0).reverse()) await close();
  await removeHomes();
}

let runs = 0;

export async function kernelWorld(
  files: Readonly<Record<string, string>>,
  extra: Partial<TaskContract> = {},
  options: KernelWorldOptions = {},
): Promise<KernelWorld> {
  const {
    record,
    fill,
    code: wish,
    more,
    hasWay = false,
    isLeft = false,
    canLose = false,
    ...rest
  } = options;
  const at: KernelHome = await kernelHome({ isLinked: canLose });
  let running = at.kernel;
  open.push(async () => {
    at.system.close();
    at.owner.close();
    await killKernel(running);
  });
  const folder = join(at.home, "..", "έργο");
  mkdirSync(folder);
  write(folder, files);
  const root = realpathSync(folder);
  runs += 1;
  const { session_id: _session, run_id: _run, ...base } = contractFor(root, extra);
  const { contract, grant } = await submit(at.system, `run-${runs}`, base);
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  if (isLeft) await store.close();
  else open.push(() => store.close());
  const way = hasWay ? await proxyTo(at.home) : null;
  if (way !== null) open.push(() => way.cut());
  const kernel = new WatchedKernel(
    await KernelTools.connect({ appHome: way?.home ?? at.home, run: grant.run }),
  );
  open.push(async () => kernel.close());
  const registry = new ToolRegistry(more);
  const rules = new OwnerRules(at.home);
  const filled = await fill?.({ home: at.home, grant, registry, kernel, rules, contract });
  if (wish?.settings !== undefined) {
    mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
    const file = join(at.home, "config", "code.json");
    writeFileSync(file, JSON.stringify(wish.settings(root)), { mode: 0o600 });
  }
  const code =
    wish === undefined
      ? null
      : await CodeIntel.connect({ appHome: at.home, run: grant.run, kernel, patienceMs: 120_000 });
  if (code !== null) {
    open.push(() => code.close());
    registry.replace(CODE_SOURCE, code.tools);
  }
  const tools = new RunTools({
    ...(code === null || wish === undefined
      ? {}
      : { editFormat: code.format(wish.format), watch: code.watch }),
    kernel,
    registry,
    settings: { ...ALL_OFF, codeMode: true, deferral: true },
    ...rest,
    ...filled,
    contract,
    record: record?.(store) ?? store,
  });
  open.push(async () => tools.close());
  let isBegun = false;
  const begin = async () => {
    if (isBegun) return;
    isBegun = true;
    await store.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
  };
  let turn = 0;
  const quiet = new AbortController().signal;
  // watches: nothing. These are the steps of the runtime for one call, and each of them is the real one.
  const call: KernelWorld["call"] = async (name, given, signal = quiet, host = tools) => {
    await begin();
    turn += 1;
    const tool = tools.tools.find((item) => item.name === name);
    if (tool === undefined) throw new Error(`the model has no tool ${name}`);
    const values = structuredClone(given) as Values;
    const planned = { contract, turn, callId: `call-${turn}`, tool, values };
    try {
      const ready = { ...planned, plan: await host.plan(planned, signal) };
      const decision = await tools.check(ready, signal);
      if (!decision.allow) return { ok: false, code: decision.code, text: decision.reason };
      return await host.run(ready, signal);
    } catch (error) {
      const { code, message } = error as { code: string; message: string };
      return { ok: false, code, text: message };
    }
  };
  const { run_id } = contract;
  return {
    ...{
      home: at.home,
      root,
      system: at.system,
      owner: at.owner,
      contract,
      grant,
      store,
      kernel,
      rules,
    },
    ...{ registry, tools, code, way, begin, call },
    events: async (phase) => {
      return (await eventsOf(at.system, run_id))
        .map((event) => event.payload as Record<string, unknown>)
        .filter((payload) => payload.phase === phase);
    },
    effects: async () => (await at.system.call("run.review", { run_id })).effects,
    losesCodeProgram: () => rmSync(join(at.home, "..", "programs", "harness-code")),
    crashKernel: async () => {
      await killKernel(running);
      running = await startKernel(at.home);
    },
  };
}
