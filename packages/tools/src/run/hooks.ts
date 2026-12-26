/**
 * The hooks around a call (plan H5), as the tools need them. `packages/hooks` runs them. Here only what an answer may do is
 * decided: it can refuse, ask or change the arguments, and it can never allow what the kernel does not.
 */
import { type ContractTypes, decode } from "@harness/protocol";
import type { TaskContract, Values } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import type { Outcome, Tool } from "../tool.ts";

export type HookInput = ContractTypes["HookInput"];
export type HookDecision = ContractTypes["HookDecision"];

export interface ToolHooks {
  /**
   * All `PreToolUse` hooks, joined into one answer. An error counts as a refusal. The call id names the call that the hooks
   * belong to, so that their spans hang below it (plan §15).
   */
  before(input: HookInput, signal: AbortSignal, callId?: string): Promise<HookDecision>;
  /** The `PostToolUse` hooks. They only look: an error is written down and changes nothing. */
  after?(input: HookInput, outcome: Outcome, signal: AbortSignal, callId?: string): Promise<void>;
}

export interface Hooked {
  readonly values: Values;
  readonly changed: boolean;
  /** A hook wants somebody to be asked, and this is why. */
  readonly ask: string | null;
}

export function hookInput(
  event: "PreToolUse" | "PostToolUse",
  contract: TaskContract,
  tool: Tool,
  values: Values,
): HookInput {
  return {
    event,
    session_id: contract.session_id,
    run_id: contract.run_id,
    project_id: contract.project.project_id,
    tool_class: tool.toolClass,
    tool_name: tool.name,
    arguments: values,
  };
}

/** Throws `ERR_HOOK_DENIED` when a hook refuses, and also when nobody knows what the hooks say. */
export async function askHooks(
  hooks: ToolHooks | undefined,
  input: HookInput,
  values: Values,
  signal: AbortSignal,
  callId?: string,
): Promise<Hooked> {
  if (hooks === undefined) return { values, changed: false, ask: null };
  let decision: HookDecision;
  try {
    // The arguments go out as a copy, so a hook that keeps them cannot change them later.
    decision = decode("HookDecision", await hooks.before(structuredClone(input), signal, callId));
  } catch {
    // intentionally ignored: whatever went wrong, a security hook that gives no answer refuses (plan H5)
    throw new ToolError(
      "ERR_HOOK_DENIED",
      "a hook gave no usable answer, so the call is refused",
      "none",
    );
  }
  if (decision.action === "deny") {
    throw new ToolError("ERR_HOOK_DENIED", `a hook refused this: ${decision.reason}`, "none");
  }
  if (decision.action === "ask") return { values, changed: false, ask: decision.reason };
  if (decision.action !== "modify") return { values, changed: false, ask: null };
  if (decision.changed_arguments === undefined) {
    throw new ToolError("ERR_HOOK_DENIED", "a hook changed the arguments and named none", "none");
  }
  // A copy again: what the hook still holds is not what the kernel will be asked about.
  const changed = structuredClone(decision.changed_arguments) as Values;
  return { values: changed, changed: true, ask: null };
}
