/** Public surface of @harness/runtime (plan §7.1, H4). Surfaces and other packages import from here. */
export { type CheckedAnswer, type CheckedCall, checkAnswer } from "./checks/answer.ts";
export type { Defect, ToolShape, Values } from "./checks/arguments.ts";
export { REFUSALS, type RefusalCode } from "./checks/codes.ts";
export { type Clock, systemClock } from "./clock.ts";
export { RuntimeError } from "./errors.ts";
export {
  defaultRows,
  type FeatureFlag,
  FlagSet,
  RUNTIME_FLAGS,
  type RuntimeFlag,
} from "./flags/registry.ts";
export { KernelRunStore, type RunGrant } from "./kernel/kernel-store.ts";
export { MemoryRunStore } from "./kernel/memory-store.ts";
export type {
  EffectRef,
  Interruption,
  NewEvent,
  ResultReceipt,
  RunStore,
} from "./kernel/run-store.ts";
export { Cancelled } from "./loop/control.ts";
export type { Observer } from "./loop/journal.ts";
export type {
  AcceptanceCheck,
  CheckResult,
  CheckRunner,
  GateDecision,
  PlannedCall,
  Steering,
  TaskContract,
  ToolCall,
  ToolGate,
  ToolHost,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
} from "./loop/ports.ts";
export { type RunDeps, type RunResult, runTask } from "./loop/run-task.ts";
export { DEFAULT_SETTINGS, type RunSettings, settingsOf } from "./loop/settings.ts";
export {
  type AdapterOptions,
  anthropicCompatible,
  openAiCompatible,
} from "./providers/adapter.ts";
export {
  type Credential,
  type CredentialBroker,
  type CredentialRequest,
  Secret,
} from "./providers/credentials.ts";
export type { ModelInfo, Price, ProviderAdapter } from "./providers/types.ts";
export type { Draft } from "./record/draft.ts";
export { change as changeDraft, type Edit as DraftEdit } from "./record/edit.ts";
export type { RecordedEvent } from "./record/events.ts";
export { RECORD_FLAG, recordFlagRows, screenMayBeRecorded } from "./record/flags.ts";
export { macRecorder } from "./record/mac-recorder.ts";
export {
  MemoryFinder,
  MemoryRules,
  type PythonProgram,
  type SkillFinder,
  type SkillRules,
} from "./record/memory.ts";
export { KernelProbation, type Probation } from "./record/probation.ts";
export type { BlockList } from "./record/protect.ts";
export { FileRecorder, type Recorder, type RecordingOrder } from "./record/recorder.ts";
export { Recordings } from "./record/recordings.ts";
export {
  type Approval,
  type Look,
  type Recorded,
  type Review,
  ShowOnce,
  type ShowOnceDeps,
} from "./record/show-once.ts";
