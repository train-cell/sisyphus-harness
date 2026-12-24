/** Public surface of @harness/organ-sdk (plan §12, H3, Appendix B): load, ring, package, run with rights, and the conformance kit. */
export { OrganError, type OrganErrorCode } from "./errors.ts";
export { type PluginFile, readFolder, sha256Of } from "./files.ts";
export { type KernelClientLike, kernelRingOf } from "./kernel-ring.ts";
export {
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
  checkDeclaredRing,
  contentRing,
  effectiveRing,
  hasFencedScript,
  isText,
  type RingFile,
  type RingReason,
  type RingResult,
  type RingRule,
} from "./ring.ts";
export {
  commandWords,
  hasRight,
  modeOf,
  type PluginAnswer,
  PluginRun,
  type RunOptions,
  writeRules,
} from "./run.ts";
