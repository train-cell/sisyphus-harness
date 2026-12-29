/** Public surface of @harness/tools (plan §7.2, §7.4). */

export { problems, type Schema, schemaProblem } from "@harness/protocol";
export { type CodeImpact, KernelCode } from "./code-intel/access.ts";
export { CodeIntel, type CodeIntelOptions } from "./code-intel/code-intel.ts";
export type { FormatName } from "./code-intel/formats.ts";
export { CODE_SOURCE } from "./code-intel/tools.ts";
export { type AsJob, headline, type ShortenOutput } from "./core/bash-tool.ts";
export {
  type CommitHands,
  type CommitLook,
  type CommitPlan,
  refusedCommit,
} from "./core/git-commit.ts";
export { CORE, CORE_TOOLS } from "./core/names.ts";
export {
  type CodemodeResult as ScriptResult,
  type CodemodeTool as ScriptTool,
  runInSandbox,
  type ScriptLimits,
} from "./core/sandbox.ts";
export { define, lineOf } from "./core/tool-search.ts";
export { type Fate, ToolError } from "./errors.ts";
export type { DocumentReader, DocumentText } from "./files/document.ts";
export {
  DOCUMENT_CACHE,
  type DocumentCacheBounds,
  withDocumentCache,
} from "./files/document-cache.ts";
export { documentsBy } from "./files/document-program.ts";
export {
  type Edited,
  type EditFormat,
  type LineRange,
  lineNumbers,
  type ShownLine,
} from "./files/edit-format.ts";
export type { Change, EditWatch } from "./files/edit-watch.ts";
export type { Formatters } from "./files/formatter.ts";
export { readHeadInside } from "./files/head.ts";
export { type HeldFolder, holdInside } from "./files/held-folder.ts";
export { isInside, type MadeFile, type MadeFiles, madeFiles } from "./files/made.ts";
export { type PictureMaker, preparePicture, shownOf } from "./files/picture.ts";
export { type Place, placeOf } from "./files/place.ts";
export { type NewVersion, replaceFile } from "./files/replace.ts";
export type { SoundReader } from "./files/sound.ts";
export {
  mayHaveOtherLetters,
  OTHER_LETTERS,
  readFileBytes,
  readTextFile,
  sha256Of,
  type TextFile,
} from "./files/text-file.ts";
export {
  type CommandAsk,
  type CommandEnd,
  type KernelAccess,
  KernelTools,
  type KernelToolsOptions,
  type RunStatus,
  wholeBlob,
} from "./kernel/access.ts";
export { type KernelLine, type Line, lineTo } from "./kernel/line.ts";
export { type AdviceDesk, type AdviceWanted, adviceTool, MOST_ADVICE } from "./own/advice.ts";
export { type AskDesk, type AskEnd, type AskedWords, askTool } from "./own/ask.ts";
export {
  type BrowserDesk,
  browserTool,
  type KeptPicture,
  type OpenedPage,
  oncePerHost,
  type PictureSize,
  type ReadPage,
} from "./own/browser.ts";
export {
  HELPER_MS,
  type Helped,
  type HelperDesk,
  helpedText,
  helperTool,
  type NamedHelper,
} from "./own/helper.ts";
export type { MemoryDesk } from "./own/memory.ts";
export { type NoteDesk, noteTool } from "./own/note.ts";
export { pastTool } from "./own/past.ts";
export { recallTool, type SearchFacts, type WatchSearch } from "./own/recall.ts";
export { type JobAsked, type JobWanted, type ScheduleDesk, scheduleTool } from "./own/schedule.ts";
export {
  MOST_STEPS,
  STEP_STATES,
  type StepOfRun,
  type StepState,
  type StepsDesk,
  stepsTool,
} from "./own/steps.ts";
export { type FoundPage, type WebDesk, webTool } from "./own/web.ts";
export { type BudgetReport, CORE_TOKENS, measure } from "./prompt/budget.ts";
export { type Counter, estimate, type TokenCount } from "./prompt/estimate.ts";
export { deferredList, type List, type SkillLine, skillList } from "./prompt/lists.ts";
export { skillsIn } from "./prompt/skill-files.ts";
export { corePrompt, type PromptParts, systemPrompt } from "./prompt/system.ts";
export { type ToolChange, ToolRegistry } from "./registry.ts";
export { togetherIn } from "./run/alike.ts";
export type { Answer, Approver, PermissionAnswer, Question } from "./run/approver.ts";
export {
  type Decision,
  type Judges,
  mayHappen,
  mayStartOutside,
  mayStartWithKeys,
} from "./run/ask.ts";
export {
  type AskedLine,
  type FileAsked,
  filesAsked,
  isWhole,
  withoutKeysIn,
} from "./run/asked-lines.ts";
export type { HookDecision, HookInput, ToolHooks } from "./run/hooks.ts";
export type { InsideLimits, RunRecord } from "./run/inside.ts";
export { FAILED_WITHOUT, lostNetwork, type NoNetwork, networkAsked } from "./run/network.ts";
export { withoutRights, withPrepare } from "./run/pipeline.ts";
export { plainWords } from "./run/plain-words.ts";
export { readable } from "./run/printed.ts";
export { CALL_PROGRESS, type Progress } from "./run/progress.ts";
export { byForm, type Redact } from "./run/redact.ts";
export { RunTools, type RunToolsOptions } from "./run/run-tools.ts";
export {
  ALL_OFF,
  ASKS_PROFILE,
  OWN_TOOL_FLAGS,
  type OwnTool,
  TOOL_FLAGS,
  type ToolSettings,
  toolSettings,
} from "./settings.ts";
export { firstSentence, folded, oneLine, visible, wholePiece } from "./text.ts";
export {
  type ActContext,
  type Action,
  type ActionRequest,
  type CallContext,
  DEFAULT_LIMITS,
  type Outcome,
  type Seen,
  type Tool,
  type ToolLimits,
} from "./tool.ts";
