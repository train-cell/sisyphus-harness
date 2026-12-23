/** The tools over the real kernel: a home, a project, a run, and the steps of the runtime. */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { KernelRunStore, type TaskContract, type ToolOutcome, type Values } from "@harness/runtime";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../../runtime/test/support/kernel-run.ts";
import { CodeIntel } from "../../src/code-intel/code-intel.ts";
import type { FormatName } from "../../src/code-intel/formats.ts";
import { CODE_SOURCE } from "../../src/code-intel/tools.ts";
import { KernelTools } from "../../src/kernel/access.ts";
import { ToolRegistry } from "../../src/registry.ts";
import { RunTools, type RunToolsOptions } from "../../src/run/run-tools.ts";
import { ALL_OFF } from "../../src/settings.ts";
import { contractFor } from "./world.ts";

export interface KernelWorld {
  readonly root: string;
  readonly system: KernelClient;
  readonly owner: KernelClient;
  readonly contract: TaskContract;
  readonly store: KernelRunStore;
  readonly kernel: KernelTools;
  readonly tools: RunTools;
  readonly code: CodeIntel | null;
  call(name: string, values: unknown, signal?: AbortSignal): Promise<ToolOutcome>;
}

const open: (() => Promise<void>)[] = [];

/** Ends everything that a test has started, the last thing first. A kernel ends before its folder goes away. */
export async function closeKernelWorlds(): Promise<void> {
  for (const close of open.splice(0).reverse()) await close();
  await removeHomes();
}

let runs = 0;

export async function kernelWorld(
  files: Readonly<Record<string, string>>,
  extra: Partial<TaskContract> = {},
  options: Partial<Omit<RunToolsOptions, "contract" | "record">> & {
    /** Around the store that the tools write to. */
    readonly record?: (store: KernelRunStore) => RunToolsOptions["record"];
    /** Edits in this form, with the look after an edit and the tools for code. The settings are those of the owner. */
    readonly code?: { readonly format: FormatName; readonly settings?: (root: string) => object };
    /** Fills the registry before the run begins, as a surface does with its servers. */
    readonly fill?: (parts: {
      readonly registry: ToolRegistry;
      readonly kernel: KernelTools;
      readonly contract: TaskContract;
    }) => Promise<void>;
  } = {},
): Promise<KernelWorld> {
  const at: KernelHome = await kernelHome();
  open.push(async () => {
    at.system.close();
    at.owner.close();
    await killKernel(at.kernel);
  });
  const folder = join(at.home, "..", "έργο");
  for (const [name, text] of Object.entries({ ".keep": "", ...files })) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const root = realpathSync(folder);
  runs += 1;
  const { session_id: _session, run_id: _run, ...base } = contractFor(root, extra);
  const { contract, grant } = await submit(at.system, `run-${runs}`, base);
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  open.push(() => store.close());
  const kernel = await KernelTools.connect({ appHome: at.home, run: grant.run });
  open.push(async () => kernel.close());
  const { record, fill, code: wish, ...rest } = options;
  const registry = new ToolRegistry();
  await fill?.({ registry, kernel, contract });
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
    contract,
    record: record?.(store) ?? store,
  });
  let turn = 0;
  const call: KernelWorld["call"] = async (name, given, signal = new AbortController().signal) => {
    if (turn === 0)
      await store.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
    turn += 1;
    const tool = tools.tools.find((item) => item.name === name);
    if (tool === undefined) throw new Error(`the model has no tool ${name}`);
    const values = structuredClone(given) as Values;
    const planned = { contract, turn, callId: `call-${turn}`, tool, values };
    try {
      const ready = { ...planned, plan: await tools.plan(planned, signal) };
      const decision = await tools.check(ready, signal);
      if (!decision.allow) return { ok: false, code: decision.code, text: decision.reason };
      return await tools.run(ready, signal);
    } catch (error) {
      const { code, message } = error as { code: string; message: string };
      return { ok: false, code, text: message };
    }
  };
  return { root, system: at.system, owner: at.owner, contract, store, kernel, tools, code, call };
}
