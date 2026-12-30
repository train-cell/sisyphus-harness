/** Public surface of @harness/runtime (plan §7.1, H4). Surfaces and other packages import from here. */
export { type CheckedAnswer, type CheckedCall, checkAnswer } from "./checks/answer.ts";
export type { Defect, ToolShape, Values } from "./checks/arguments.ts";
export { REFUSALS, type RefusalCode } from "./checks/codes.ts";
export { type Clock, systemClock } from "./clock.ts";
export { RuntimeError } from "./errors.ts";
export {
  type FeatureFlag,
  FlagSet,
  RUNTIME_FLAGS,
  type RuntimeFlag,
} from "./flags/registry.ts";
export { commandContract, isCommandRun, isKeptCommand } from "./interaction/command-run.ts";
export { instructionOf, type LineComment } from "./interaction/comment.ts";
export { BEGIN, END, FileLog, partsOf } from "./interaction/file-log.ts";
export {
  type FileState,
  isSame,
  look,
  MAX_KEPT_BYTES,
  type MaybeFile,
} from "./interaction/files.ts";
export { type HeldFolder, heldFolders } from "./interaction/held-folder.ts";
export { JOIN_TURN, JoinLog } from "./interaction/join-log.ts";
export {
  MAX_MESSAGE_CHARS,
  type Sent,
  type SessionMessage,
  SessionMessages,
} from "./interaction/messages.ts";
export { type ContractFor, type NextTask, runOf, SessionQueue } from "./interaction/queue.ts";
export {
  type Action,
  type Applying,
  applyRewind,
  copyFiles,
  type Done,
  dropParts,
  logOf,
  type Note,
  type Plan,
  planRewind,
  type RunRecord,
  type Target,
} from "./interaction/rewind.ts";
export { isRewindRun, rewindContract } from "./interaction/rewind-run.ts";
export { MOST_WISH_LETTERS, ShortenWishes } from "./interaction/shorten.ts";
export {
  keptOf,
  type SnapshotHost,
  type SnapshotOptions,
  withSnapshots,
} from "./interaction/snapshots.ts";
export { ASIDE, type Said, SessionTree, SessionTrees } from "./interaction/tree.ts";
export { MAX_FILES, WorkTree } from "./interaction/work-tree.ts";
export { type JobEnd, jobReport } from "./jobs/report.ts";
export {
  type CarrierOptions,
  carriedMessage,
  kernelCarrier,
  type MessageOptions,
} from "./kernel/kernel-carrier.ts";
export { kernelBegun, kernelScale } from "./kernel/kernel-scale.ts";
export { KernelRunStore, keptBytes, type RunGrant } from "./kernel/kernel-store.ts";
export { MemoryRunStore } from "./kernel/memory-store.ts";
export type {
  EffectRef,
  Interruption,
  JsonRecord,
  NewEvent,
  ResultReceipt,
  RunStore,
} from "./kernel/run-store.ts";
export { type Artifact, textFor } from "./learning/draft.ts";
export {
  LEARNING_FLAGS,
  type LearningFlag,
  learningIsOn,
} from "./learning/flags.ts";
export type { Redact } from "./learning/guard.ts";
export type { Act, Round } from "./learning/history.ts";
export type { Learned, LearnedCode, Proposal } from "./learning/learned.ts";
export {
  type Conversation,
  Learner,
  type LearnerDeps,
  type LessonToTry,
} from "./learning/learner.ts";
export { lessonLock, locked } from "./learning/lock.ts";
export type { OriginOf } from "./learning/origin.ts";
export { recordedInKernel, roundsOf } from "./learning/record.ts";
export {
  type Files,
  isAsListed,
  type Manifest,
  type OwnFile,
  RULE_FILE,
  RULE_PREFIX,
  SKILL_FILE,
  versionFiles,
} from "./learning/shelf.ts";
export {
  type MemoryCommand,
  MemoryProgram,
  type OpenedSkill,
  type SkillDesk,
  type SkillVersions,
} from "./learning/skill-desk.ts";
export { type Replayer, type ReplayPlace, type Room, replayIn } from "./learning/trial.ts";
export type { AnswerForm } from "./loop/answer-form.ts";
export { Cancelled } from "./loop/control.ts";
export { type Grace, withGrace } from "./loop/grace.ts";
export type { Observer } from "./loop/journal.ts";
export { withoutKeys } from "./loop/keyless.ts";
export {
  type LastWords,
  type Lead,
  type LeadDeps,
  type Leading,
  leadTask,
  TaskOver,
} from "./loop/lead-task.ts";
export type { LimitWait } from "./loop/model-call.ts";
export { NEAR_LIMIT, type NearLimit, NearTask } from "./loop/near-limits.ts";
export {
  type Fewer,
  fewerPictures,
  type Picture,
  picturesOf,
  type ShownPicture,
  sentOf,
} from "./loop/pictures.ts";
export type {
  AcceptanceCheck,
  AnswerWatcher,
  AskAside,
  Beside,
  CheckAnswer,
  CheckResult,
  CheckRunner,
  ContextDoor,
  GateDecision,
  History,
  Inbox,
  NamedFiles,
  PlannedCall,
  Steering,
  StreamPiece,
  StreamWatch,
  TaskContract,
  Told,
  ToolCall,
  ToolGate,
  ToolHost,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
  WaitingMessage,
  WorkFacts,
} from "./loop/ports.ts";
export { receiptOf, type Undone } from "./loop/receipt.ts";
export { MAX_IDENTICAL_FAILURES } from "./loop/repeats.ts";
export { type Line, type RunDeps, type RunResult, runTask } from "./loop/run-task.ts";
export { DEFAULT_SETTINGS, type RunSettings, settingsOf } from "./loop/settings.ts";
export { type AttemptUse, NO_USE, totalUse, type Usage } from "./loop/spend.ts";
export {
  type AdapterOptions,
  anthropicCompatible,
  loadClients,
  openAiCompatible,
  openAiResponses,
} from "./providers/adapter.ts";
export {
  CONFORMANCE_CHECKS,
  type ConformanceFinding,
  conformanceOf,
} from "./providers/conformance.ts";
export {
  type Credential,
  type CredentialBroker,
  type CredentialRequest,
  Secret,
} from "./providers/credentials.ts";
export {
  EFFORT_LEVELS,
  effortFor,
  effortsIn,
  isEffort,
  type TakenEffort,
} from "./providers/effort.ts";
export { type HereAs, isLoopback, thisComputer, WRITE_IT_SO } from "./providers/this-computer.ts";
export type { Effort, ModelInfo, Price, ProviderAdapter } from "./providers/types.ts";
export {
  BYTES_PER_TOKEN,
  estimateTokens,
  highestCost,
  mostInputTokens,
} from "./providers/weight.ts";
export type { Draft } from "./record/draft.ts";
export { change as changeDraft, type Edit as DraftEdit } from "./record/edit.ts";
export type { RecordedEvent } from "./record/events.ts";
export { RECORD_FLAG, screenMayBeRecorded } from "./record/flags.ts";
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
export { ProviderKeys } from "./retry/keys.ts";
export { FAILURE_CLASSES, type FailureClass, failureIn } from "./retry/policy.ts";
export { languageMix } from "./trace/attributes.ts";
export {
  type Asked,
  askedOf,
  type Cause,
  type Front,
  frontHash,
  type Miss,
  missesOf,
} from "./trace/cache-miss.ts";
export { toolSpanId, turnSpanId } from "./trace/ids.ts";
export { KernelTrace, type KernelTraceOptions } from "./trace/kernel.ts";
export {
  type Measured,
  metricsOf,
  metricsOfRuns,
  type RunsMetrics,
  type SpanRow,
  type TraceMetrics,
} from "./trace/metrics.ts";
export {
  DUTIES,
  type Duty,
  type Share,
  type Split,
  type SplitRun,
  type SplitSpan,
  splitOf,
} from "./trace/split.ts";
export type {
  EndSpan,
  RunTrace,
  SpanAttributes,
  SpanName,
  SpanStatus,
  SpanValue,
} from "./trace/trace.ts";
