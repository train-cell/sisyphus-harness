/** Public surface of @harness/organ-sdk (plan §12, H3, Appendix B): load, ring, rights and scopes, package, run, and the conformance kit. */

export {
  canonicalJson,
  loadCases,
  type NegativeCase,
  type PluginCases,
  type PositiveCase,
} from "./cases.ts";
export { type Check, type CheckEnv, type Conformance, checkPlugin, MIN_NEGATIVE } from "./check.ts";
export { OrganError, type OrganErrorCode } from "./errors.ts";
export { type PluginFile, readFolder, sha256Of } from "./files.ts";
export { type KernelClientLike, kernelKindOf, kernelRingOf } from "./kernel-ring.ts";
export {
  type ArtifactKind,
  KERNEL_KIND,
  KIND_FLOOR,
  ORGAN_KINDS,
  type OrganKind,
  type OrganRing,
  PERMISSION_NAMES,
  type PermissionName,
  RIGHT_RAISES,
  RING_RANK,
} from "./kinds.ts";
export {
  loadPackage,
  loadSource,
  type OrganManifest,
  type Plugin,
  packFolder,
  toArtifactFile,
  versionDigest,
} from "./plugin.ts";
export {
  checkKindRing,
  checkScopes,
  KIND_RINGS,
  PROMPT_BUDGET_TOKENS,
  scopeProblem,
  WHOLE_SCOPE,
} from "./policy.ts";
export { type Report, reportOn, type Unreadable } from "./report.ts";
export {
  checkDeclaredRing,
  contentRing,
  DATA_EXTENSIONS,
  effectiveRing,
  HOOK_FILE,
  HOST_EXTENSIONS,
  isText,
  type RingFile,
  type RingReason,
  type RingResult,
  type RingRule,
  SCRIPT_EXTENSIONS,
} from "./ring.ts";
export {
  commandWords,
  hasRight,
  isTextTest,
  modeOf,
  type PluginAnswer,
  PluginRun,
  type RunOptions,
  testWords,
  writeRules,
} from "./run.ts";
export { decodeText, type Finding, findingsOf, hiddenIn, scanBytes } from "./scan.ts";
export {
  type Admission,
  type AdmitOptions,
  admitStranger,
  approveRights,
  type Origin,
  renew,
  runnable,
} from "./strangers.ts";
