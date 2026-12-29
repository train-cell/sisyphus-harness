/** Public surface of @harness/hooks (plan §12 "Hooks", H5). */
export type { HookDecision, HookStatus } from "./answer.ts";
export {
  type Approval,
  approvalsPath,
  approveHook,
  readApprovals,
  withdrawHook,
} from "./approvals.ts";
export { compactionSteps } from "./compaction.ts";
export { type ConnectedHooks, type ConnectOptions, connectHooks } from "./connect.ts";
export { HookError } from "./errors.ts";
export { canChange, canRefuse, type HookEvent, type HookManifest, isSecurity } from "./events.ts";
export { changeFile, readOwned } from "./files.ts";
export { HOOKS_FLAG, hooksAreOn } from "./flags.ts";
export { type Answer, type HookProblem, RunHooks, type RunHooksOptions } from "./hooks.ts";
export {
  type HookExecution,
  type HookLog,
  type HookRecord,
  KernelHookLog,
  MemoryHookLog,
} from "./log.ts";
export { systemNode } from "./program.ts";
export {
  type ActionRequest,
  type HookInput,
  kernelRights,
  type Recheck,
  type Right,
} from "./rights.ts";
export { eventInput, type HookedResult, type HookedRunOptions, runWithHooks } from "./run.ts";
export { type HookEnd, type HookRunner, type HookStart, KernelHookRunner } from "./runner.ts";
export { type ActiveHook, type HookPlaces, HookSet, type ListedHook, listHooks } from "./set.ts";
export { type HookSource, readHook } from "./source.ts";
export {
  type Asker,
  type HookedTools,
  type HookQuestion,
  type ToolHooks,
  toolHooks,
  withHooks,
} from "./tools.ts";
