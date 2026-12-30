/** Public surface of @harness/context (plan 7.3, H6). */
export {
  BackgroundCompaction,
  type BackgroundOptions,
  type TurnBorder,
} from "./background/compaction.ts";
export {
  type FilterKernel,
  type FilterRecord,
  OutputFilters,
  type ShortOutput,
  withFilters,
  withFilterWatch,
} from "./background/filters.ts";
export {
  type AddedRule,
  type RuleFile,
  type RuleOrigin,
  RuleWatch,
  rulesIn,
  type TriggeredRule,
  usableRules,
} from "./background/rules.ts";
export {
  COMPACTION_STEPS,
  type CompactionInput,
  type CompactionPorts,
  type CompactionResult,
  type CompactionStep,
  compact,
  comparePinned,
} from "./compaction/compact.ts";
export { type OpenFailure, openFailures } from "./compaction/facts.ts";
export {
  type Handoff,
  type HandoffStore,
  KernelHandoffs,
  type NewHandoff,
} from "./compaction/handoffs.ts";
export { type Complete, modelOrRules, modelWriter } from "./compaction/model-writer.ts";
export { newTaskNote, type StateOfTask } from "./compaction/new-task.ts";
export {
  type CompactionDiff,
  type HooksOfTurn,
  KernelSnapshots,
  type SnapshotInput,
  type SnapshotStore,
} from "./compaction/snapshots.ts";
export { heldFields, readStateMessage } from "./compaction/state-message.ts";
export { extractSummary, type SummaryInput, type SummaryWriter } from "./compaction/summary.ts";
export { compactWhenFull, type WhenFull } from "./compaction/when-full.ts";
export { Conversation, type ConversationStart } from "./conversation.ts";
export {
  CALIBRATED_PROFILE,
  type Counted,
  type CountOptions,
  countText,
  KernelCounter,
  PLAIN_PROFILE,
  type TextClass,
  type TokenCount,
  type TokenCounter,
} from "./counting/counter.ts";
export { ContextError } from "./errors.ts";
export { type EvidenceHostOptions, withEvidence } from "./evidence/host.ts";
export { relevantLines, type Shown } from "./evidence/lines.ts";
export {
  type CachedHost,
  type ReadCacheOptions,
  type ReadScope,
  withReadCache,
} from "./evidence/read-cache.ts";
export {
  type EvidenceStore,
  handlesIn,
  KernelEvidence,
  MemoryEvidence,
} from "./evidence/store.ts";
export { CONTEXT_FLAGS, type ContextFlag, ContextFlags } from "./flags.ts";
export {
  type AskReason,
  type FollowUp,
  type FollowUpInput,
  followUp,
  type KnownProject,
  languageAfter,
  readFollowUp,
} from "./followup/follow-up.ts";
export { type GitRunner, type GitState, gitIn, NO_HOOKS, readGit, SharedLook } from "./git.ts";
export { findLiterals, type LiteralKind } from "./literals/find.ts";
export {
  type Literal,
  type Masked,
  maskLiterals,
  restoreLiterals,
  restoreSome,
} from "./literals/mask.ts";
export {
  type ContextMessage,
  inNotice,
  isNotice,
  type MessagePart,
  noticeOf,
  textOf,
} from "./messages.ts";
export {
  type ChangeKind,
  type ChangePlan,
  changeNotice,
  planChange,
  type Setup,
} from "./prefix/change.ts";
export { type Moment, Notices, withNotices } from "./prefix/notices.ts";
export {
  buildPrefix,
  PREFIX_FORMAT,
  type PrefixPart,
  type PrefixSource,
  type PrefixTool,
  type StablePrefix,
} from "./prefix/prefix.ts";
export {
  type CompactionPolicy,
  NoRoomError,
  type Omitted,
  type Reservation,
  type ReserveInput,
  Room,
  type RoomChoice,
  reserve,
  SLOT_ORDER,
  type Slot,
  type SlotItem,
} from "./slots/reserve.ts";
export { type ContextLanguage, PINNED_FIELDS, type PinnedState } from "./state.ts";
