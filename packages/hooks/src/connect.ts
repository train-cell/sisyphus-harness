/** The hooks of one run over the real kernel, or none when the flag is off. A surface calls this once for each run. */
import { KernelClient } from "@harness/protocol";
import { type Clock, type RunGrant, systemClock } from "@harness/runtime";
import { type FeatureFlag, hooksAreOn } from "./flags.ts";
import { type HookProblem, RunHooks } from "./hooks.ts";
import { type HookLog, KernelHookLog, type KernelLogOptions } from "./log.ts";
import { type ActionRequest, type HookInput, kernelRights, type Recheck } from "./rights.ts";
import { KernelHookRunner } from "./runner.ts";
import { type HookPlaces, HookSet } from "./set.ts";

export interface ConnectOptions extends Omit<HookPlaces, "projectRoot"> {
  readonly run: RunGrant["run"];
  readonly modelId: string;
  readonly providerId: string;
  readonly flags: readonly FeatureFlag[];
  /** What is wrong with changed arguments, by the schema of their tool. Null when they fit. */
  readonly misfit: Recheck["misfit"];
  /** What a call would do, for the kernel. The tool knows it. */
  readonly requestsOf: (input: HookInput) => Promise<readonly ActionRequest[]>;
  readonly onProblem?: (problem: HookProblem) => void;
  readonly trace?: KernelLogOptions["trace"];
  readonly parentOf?: KernelLogOptions["parentOf"];
  readonly originId?: KernelLogOptions["originId"];
  readonly clock?: Clock;
}

export interface ConnectedHooks {
  readonly hooks: RunHooks;
  /** What has run, for the snapshots of the turns. */
  readonly log: HookLog;
  close(): void;
}

export async function connectHooks(options: ConnectOptions): Promise<ConnectedHooks | null> {
  const { appHome, run, modelId, providerId, flags, misfit, requestsOf, onProblem } = options;
  if (!hooksAreOn(modelId, flags)) return null;
  const { root } = run.contract.project;
  const set = await HookSet.open({ ...options, projectRoot: root });
  for (const { manifest, problem } of set.hooks) {
    const { hook_id, event } = manifest;
    if (problem !== null) onProblem?.({ hook_id, event, text: `it is blocked: ${problem}` });
  }
  const client = await KernelClient.connect({ appHome, as: "system" });
  const runner = new KernelHookRunner({ appHome, run, client });
  const log = new KernelHookLog({
    client,
    contract: run.contract,
    modelId,
    providerId,
    startedMs: Date.parse(run.created_at),
    clock: options.clock ?? systemClock,
    ...(options.trace === undefined ? {} : { trace: options.trace }),
    ...(options.parentOf === undefined ? {} : { parentOf: options.parentOf }),
    ...(options.originId === undefined ? {} : { originId: options.originId }),
  });
  const hooks = new RunHooks({
    set,
    runner,
    log,
    recheck: { misfit, right: kernelRights(client, run.run_id, requestsOf) },
    ...(onProblem === undefined ? {} : { onProblem }),
  });
  const close = () => {
    runner.close();
    client.close();
  };
  return { hooks, log, close };
}
