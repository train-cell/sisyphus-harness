/**
 * A whole run as the program does it: the loop of the runtime, the tools, the record and the sandbox of the real kernel, and checks
 * that run their command there. Only the model is scripted, behind a real server (`runtime/test/support/replay.ts`).
 */
import type { ContractTypes } from "@harness/protocol";
import {
  type ProviderAdapter,
  type RunDeps,
  type RunResult,
  runTask,
  type TaskContract,
} from "@harness/runtime";
import { eventsOf } from "../../../runtime/test/support/kernel-run.ts";
import { checksOf, commandCheck } from "./checks.ts";
import { type KernelWorld, type KernelWorldOptions, kernelWorld } from "./kernel-world.ts";

export interface RealRunOptions {
  readonly files?: Readonly<Record<string, string>>;
  readonly contract?: Partial<TaskContract>;
  readonly world?: KernelWorldOptions;
  /** What this run has instead of the usual parts, for example another host around the tools. */
  readonly deps?: (at: KernelWorld) => Partial<RunDeps>;
}

export interface RealRun {
  readonly at: KernelWorld;
  readonly result: RunResult;
  readonly events: readonly ContractTypes["RunEvent"][];
}

export async function realRun(
  provider: ProviderAdapter,
  { files = { "note.md": "παλιό κείμενο" }, contract, world, deps }: RealRunOptions = {},
): Promise<RealRun> {
  const at = await kernelWorld(
    files,
    { acceptance_checks: [commandCheck("cat note.md")], ...contract },
    world,
  );
  const result = await runTask(at.contract, {
    ...{ provider, modelId: "replay-model", systemPrompt: "Είσαι βοηθός." },
    ...{
      host: at.tools,
      gate: at.tools,
      store: at.store,
      checks: checksOf(at.contract, at.kernel),
    },
    ...deps?.(at),
  });
  return { at, result, events: await eventsOf(at.system, at.contract.run_id) };
}
