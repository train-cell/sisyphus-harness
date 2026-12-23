/** What the ten events of a run have in common and where they differ (plan §12, H5). */
import type { ContractTypes } from "@harness/protocol";

export type HookEvent = ContractTypes["HookEvent"];
export type HookManifest = ContractTypes["HookManifest"];

/** Something is about to happen, so a hook can still refuse it. The other five events only tell what has happened. */
const BEFORE: ReadonlySet<HookEvent> = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PreCompact",
  "SubagentStart",
]);
/** Here the arguments are a request that can be made smaller. A prompt or a session has nothing to change. */
const CHANGEABLE: ReadonlySet<HookEvent> = new Set(["PreToolUse", "SubagentStart"]);
/** Hooks of these events are security hooks, whatever their manifest says. */
const ALWAYS_SECURITY: ReadonlySet<HookEvent> = new Set(["PreToolUse", "SubagentStart"]);
const ABOUT_TOOLS: ReadonlySet<HookEvent> = new Set(["PreToolUse", "PostToolUse"]);

export const canRefuse = (event: HookEvent): boolean => BEFORE.has(event);
export const canChange = (event: HookEvent): boolean => CHANGEABLE.has(event);
export const isAboutTools = (event: HookEvent): boolean => ABOUT_TOOLS.has(event);

/** A security hook that gives no usable answer refuses. Any other hook is then written down as an error. */
export function isSecurity({ event, security }: Pick<HookManifest, "event" | "security">): boolean {
  return ALWAYS_SECURITY.has(event) || (security && canRefuse(event));
}

/** The time limit of a manifest that names none. */
export function defaultTimeoutMs(of: Pick<HookManifest, "event" | "security">): number {
  return isSecurity(of) ? 2_000 : 10_000;
}
