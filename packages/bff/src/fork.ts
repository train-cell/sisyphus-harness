/**
 * The look of a fork from a turn of a conversation (plan H13 "fork"), as the server gives it: from the turn snapshots that the kernel kept.
 * The project folder is not read here, so "now" is the last turn of the conversation as it was recorded. What was not kept is a gap that says
 * so: a state that is not kept is never a 0 or an empty list.
 */
import type { KernelClient } from "@harness/protocol";
import { ApiError } from "./errors.ts";

/** What the kernel kept of a turn, for the look. */
export interface Kept {
  readonly model_id: string;
  readonly git_head_sha: string | null;
  /** The files that had changes at that turn, or null when the list was not kept. */
  readonly modified_files: readonly string[] | null;
  readonly has_contract: boolean;
}

export type Gap =
  | { readonly code: "base_not_kept" }
  | { readonly code: "base_moved"; readonly then: string; readonly now: string }
  | { readonly code: "file_list_not_kept" }
  | { readonly code: "files_moved"; readonly then: number; readonly now: number }
  | { readonly code: "patch_not_kept"; readonly files: number }
  | { readonly code: "contract_not_kept" }
  | { readonly code: "tool_versions_not_kept" };

export interface Pins {
  readonly base: { readonly kept: boolean; readonly git_head_sha: string | null };
  readonly uncommitted_patch: { readonly kept: boolean; readonly files: number | null };
  readonly file_list: { readonly kept: boolean; readonly files: readonly string[] | null };
  readonly contract: { readonly kept: boolean };
  readonly model: { readonly kept: true; readonly model_id: string };
  readonly tool_versions: { readonly kept: false };
}

export interface Look {
  readonly is_partial: boolean;
  readonly gaps: readonly Gap[];
  readonly pins: Pins;
}

/** The look of a fork from turn `turn`: the state at its end is the snapshot of the next turn, or of this one when it is the last. */
export async function lookAt(
  system: KernelClient,
  session_id: string,
  turn: number,
): Promise<Look> {
  const turns = await turnsOf(system, session_id);
  if (!turns.includes(turn))
    throw new ApiError(404, "ERR_NOT_FOUND", "nothing of this turn was kept");
  const last = turns.at(-1) ?? turn;
  const then = keptOf(await recordAt(system, session_id, Math.min(turn + 1, last)));
  const now = keptOf(await recordAt(system, session_id, last));
  return lookOf(then, now);
}

export function keptOf({
  model_id,
  pinned_state,
}: {
  readonly model_id: string;
  readonly pinned_state: unknown;
}): Kept {
  const state = isRecord(pinned_state) ? pinned_state : {};
  const files = state.modified_files;
  return {
    model_id,
    git_head_sha: typeof state.git_head_sha === "string" ? state.git_head_sha : null,
    modified_files:
      Array.isArray(files) && files.every((file) => typeof file === "string")
        ? (files as string[])
        : null,
    has_contract: isRecord(state.active_contract),
  };
}

/** The gaps of a fork, and what it pins. A thing that was not kept is named, never shown as 0. */
export function lookOf(then: Kept, now: Kept): Look {
  const gaps: Gap[] = [];
  if (then.git_head_sha === null || now.git_head_sha === null) gaps.push({ code: "base_not_kept" });
  else if (then.git_head_sha !== now.git_head_sha)
    // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
    gaps.push({ code: "base_moved", then: then.git_head_sha, now: now.git_head_sha });
  if (then.modified_files === null || now.modified_files === null)
    gaps.push({ code: "file_list_not_kept" });
  else if (!sameFiles(then.modified_files, now.modified_files))
    gaps.push({
      code: "files_moved",
      // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
      then: then.modified_files.length,
      now: now.modified_files.length,
    });
  if (then.modified_files !== null && then.modified_files.length > 0)
    gaps.push({ code: "patch_not_kept", files: then.modified_files.length });
  if (!then.has_contract) gaps.push({ code: "contract_not_kept" });
  gaps.push({ code: "tool_versions_not_kept" });
  return { is_partial: gaps.length > 0, gaps, pins: pinsOf(then) };
}

function pinsOf(then: Kept): Pins {
  const files = then.modified_files;
  return {
    base:
      then.git_head_sha === null
        ? { kept: false, git_head_sha: null }
        : { kept: true, git_head_sha: then.git_head_sha },
    uncommitted_patch:
      files === null
        ? { kept: false, files: null }
        : { kept: files.length === 0, files: files.length },
    file_list: files === null ? { kept: false, files: null } : { kept: true, files },
    contract: { kept: then.has_contract },
    model: { kept: true, model_id: then.model_id },
    tool_versions: { kept: false },
  };
}

function sameFiles(a: readonly string[], b: readonly string[]): boolean {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((file, index) => file === right[index]);
}

async function turnsOf(system: KernelClient, session_id: string): Promise<number[]> {
  const found: number[] = [];
  let cursor: string | null = null;
  do {
    const page = (await system.call("ledger.session_turns", {
      session_id,
      limit: 100,
      ...(cursor === null ? {} : { cursor }),
    })) as { items: { turn_index: number }[]; next_cursor: string | null };
    for (const item of page.items) found.push(item.turn_index);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return found;
}

async function recordAt(
  system: KernelClient,
  session_id: string,
  turn_index: number,
): Promise<{ model_id: string; pinned_state: unknown }> {
  return (await system.call("ledger.get_turn_snapshots", {
    session_id,
    turn_index,
  })) as { model_id: string; pinned_state: unknown };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
