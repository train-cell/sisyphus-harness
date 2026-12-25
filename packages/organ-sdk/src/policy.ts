/**
 * What each kind of organ may be, and what a right may cover. Both come from the table of H3 and from the sandbox that the kernel has,
 * and from nothing else. No right is forbidden to a kind: a right raises the ring of the plugin, and the ring must be one that the kind
 * is delivered in (H3). A right with a scope gets exactly that scope, or it is refused with a sentence that says why.
 */
import { OrganError } from "./errors.ts";
import type { OrganKind, OrganRing, PermissionName } from "./kinds.ts";

/** The rings in which each kind is delivered, from the table of H3: text, script, or host code (Ring 1). */
export const KIND_RINGS: Readonly<Record<OrganKind, readonly OrganRing[]>> = {
  skill_hook: ["ring_2a", "ring_2b"],
  tokenizer: ["ring_2a", "ring_2b", "ring_1"],
  toolpack: ["ring_2b", "ring_1"],
  automation: ["ring_2b"],
  gateway: ["ring_1"],
  backend: ["ring_1"],
  surface: ["ring_1"],
  memory_context: ["ring_2a", "ring_1"],
};

/** Most tokens that the prompt of one organ may cost, as the kernel counts them with its upper bound. */
export const PROMPT_BUDGET_TOKENS = 2000;

/** The scope that means the whole of what the right covers: the project for a file right, the whole plugin for a program. */
export const WHOLE_SCOPE = ".";

/** Refuses a declared ring that the kind is not delivered in. The message says which rings the kind has. */
export function checkKindRing(kind: OrganKind, declared: OrganRing): void {
  if (!KIND_RINGS[kind].includes(declared)) {
    throw new OrganError(
      "ERR_RING_NOT_ALLOWED",
      `a ${kind} is delivered in ${KIND_RINGS[kind].join(" or ")}, not in ${declared}`,
    );
  }
}

/**
 * The sentence that refuses a scope the sandbox cannot give exactly, or null when the scope is given exactly. `programs` are the
 * programs of the plugin, which are the only things that a `process_exec` scope may name.
 */
export function scopeProblem(
  permission: PermissionName,
  scopes: readonly string[],
  programs: readonly string[],
): string | null {
  if (permission === "network_connect")
    return "the sandbox cannot yet give network_connect for one host or address, so this right cannot be declared";
  if (scopes.length === 0) return `${permission} needs at least one scope`;
  if (permission === "process_exec") {
    const unknown = scopes.find((scope) => scope !== WHOLE_SCOPE && !programs.includes(scope));
    return unknown === undefined
      ? null
      : `process_exec names ${unknown}, which is not a program of the plugin`;
  }
  const narrower = scopes.find((scope) => scope !== WHOLE_SCOPE);
  if (narrower === undefined) return null;
  if (permission === "fs_read" || permission === "fs_write")
    return `the sandbox gives ${permission} for the whole project only, so the scope must be "${WHOLE_SCOPE}" and not ${narrower}`;
  return `the kernel checks ${permission} at each use and cannot yet check a narrower scope, so the scope must be "${WHOLE_SCOPE}"`;
}

/** Refuses the first right whose scope the sandbox cannot give exactly. */
export function checkScopes(
  grants: readonly { readonly permission: PermissionName; readonly scopes: readonly string[] }[],
  programs: readonly string[],
): void {
  for (const grant of grants) {
    const problem = scopeProblem(grant.permission, grant.scopes, programs);
    if (problem !== null) throw new OrganError("ERR_SCOPE_UNSUPPORTED", problem);
  }
}
