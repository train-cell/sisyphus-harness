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
export { instructionOf, type LineComment } from "./interaction/comment.ts";
export {
  MAX_MESSAGE_CHARS,
  type Sent,
  type SessionMessage,
  SessionMessages,
} from "./interaction/messages.ts";
export { type ContractFor, type NextTask, runOf, SessionQueue } from "./interaction/queue.ts";
export { SessionTree, SessionTrees } from "./interaction/tree.ts";
export { type JobEnd, jobReport } from "./jobs/report.ts";
export { KernelRunStore, type RunGrant } from "./kernel/kernel-store.ts";
export { MemoryRunStore } from "./kernel/memory-store.ts";
export type {
  EffectRef,
  Interruption,
  NewEvent,
  ResultReceipt,
  RunStore,
} from "./kernel/run-store.ts";
export { textFor } from "./learning/draft.ts";
export {
  LEARNING_FLAGS,
  type LearningFlag,
  learningFlagRows,
  learningIsOn,
} from "./learning/flags.ts";
export type { Redact } from "./learning/guard.ts";
export type { Act, Round } from "./learning/history.ts";
export type { Learned, LearnedCode, Proposal } from "./learning/learned.ts";
export { type Conversation, Learner, type LearnerDeps } from "./learning/learner.ts";
export type { OriginOf } from "./learning/origin.ts";
export type { OwnFile } from "./learning/place.ts";
export type { IsOfPerson } from "./learning/record.ts";
export { type MemoryCommand, MemoryProgram, type SkillDesk } from "./learning/skill-desk.ts";
export { type Replayer, type ReplayPlace, type Room, replayIn } from "./learning/trial.ts";
export { Cancelled } from "./loop/control.ts";
export type { Observer } from "./loop/journal.ts";
export type {
  AcceptanceCheck,
  AnswerWatcher,
  CheckResult,
  CheckRunner,
  ContextDoor,
  GateDecision,
  History,
  Inbox,
  PlannedCall,
  Steering,
  StreamPiece,
  StreamWatch,
  TaskContract,
  ToolCall,
  ToolGate,
  ToolHost,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
  WaitingMessage,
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
