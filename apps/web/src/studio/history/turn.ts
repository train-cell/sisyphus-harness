/**
 * What the turns of one run show (plan H13 "Turn inspector", §14). The kernel keeps a snapshot for each turn of a session. A turn of a run
 * is counted from the session turn after which the run went on (`follows`), as the CLI counts it (`packages/cli/src/work/turns.ts`).
 * Everything here is worked out from the record. What the record does not keep stays absent, and is never shown as 0.
 */
import type { ContractTypes } from "@harness/protocol";

export type RunEvent = ContractTypes["RunEvent"];
export type TurnSnapshot = ContractTypes["TurnSnapshot"];

/** The parts of the context in the order in which the page shows them. */
export const SLOTS = [
  "system",
  "procedural",
  "working",
  "skills",
  "history",
  "output_reserve",
] as const;
export type Slot = (typeof SLOTS)[number];

export interface RunTurns {
  /** The numbers of the turns of the run, ascending. */
  readonly numbers: readonly number[];
  /** The session turns that came before this run, zero when it began the conversation. */
  readonly follows: number;
}

type Payload = { readonly [name: string]: unknown };

/** The turns of a run, from the record of its events: each number that an event gives, and where the session numbering begins. */
export function runTurnsOf(events: readonly RunEvent[]): RunTurns {
  const numbers = new Set<number>();
  let follows = 0;
  for (const { payload: given } of events) {
    const payload = given as Payload;
    if (typeof payload.turn === "number" && payload.turn >= 1) numbers.add(payload.turn);
    if (payload.phase === "context") follows = followsOf(payload.follows) ?? follows;
  }
  return { numbers: [...numbers].sort((a, b) => a - b), follows };
}

const followsOf = (value: unknown): number | null => {
  if (typeof value !== "object" || value === null) return null;
  const turn = (value as { readonly turn?: unknown }).turn;
  return typeof turn === "number" ? turn : null;
};

/** With what the run worked, `provider/model`. Null when its record does not say it. */
export function modelOf(events: readonly RunEvent[]): string | null {
  for (const { payload: given } of events) {
    const { phase, model } = given as Payload;
    if (phase === "setup" && typeof model === "string") return model;
  }
  return null;
}

/** Turn `turn` of a run is this turn of the session. */
export const sessionTurnOf = (follows: number, turn: number): number => follows + turn;

/** A snapshot of another run's branch of the session is not this run's turn. One without a contract is taken as this run's. */
export function isOwnSnapshot(snapshot: TurnSnapshot, runId: string): boolean {
  const contract = snapshot.pinned_state.active_contract;
  return contract === undefined || contract === null || contract.run_id === runId;
}

export interface Part {
  readonly slot: Slot;
  readonly tokens: number;
  /** Its part of all the tokens of the turn, from 0 to 1. */
  readonly share: number;
}

export function slotsOf(usage: TurnSnapshot["context_budget"]): readonly Part[] {
  const total = SLOTS.reduce((sum, slot) => sum + usage[slot], 0);
  return SLOTS.map((slot) => ({
    slot,
    tokens: usage[slot],
    share: total === 0 ? 0 : usage[slot] / total,
  }));
}

export interface Difference {
  readonly slots: readonly { readonly slot: Slot; readonly delta: number }[];
  /** How many hooks more (or fewer) ran in the turn than in the one before. */
  readonly hooks: number;
  readonly filesAdded: readonly string[];
  readonly filesGone: readonly string[];
  readonly commitChanged: boolean;
}

/** What changed from the turn before. Null when the turn before is not kept, so there is nothing to compare with. */
export function differenceOf(before: TurnSnapshot | null, now: TurnSnapshot): Difference | null {
  if (before === null) return null;
  const was = before.pinned_state.modified_files;
  const is = now.pinned_state.modified_files;
  return {
    slots: SLOTS.map((slot) => ({
      slot,
      delta: now.context_budget[slot] - before.context_budget[slot],
    })),
    hooks: now.hooks_executed.length - before.hooks_executed.length,
    filesAdded: is.filter((file) => !was.includes(file)),
    filesGone: was.filter((file) => !is.includes(file)),
    commitChanged: before.pinned_state.git_head_sha !== now.pinned_state.git_head_sha,
  };
}

export interface Compaction {
  readonly pinnedMatch: boolean;
  readonly mismatched: readonly string[];
  readonly dropped: number;
  readonly summarized: number;
}

/** What a compaction in this turn pinned and shortened. Null when the turn has no compaction in its record. */
export function compactionOf(snapshot: TurnSnapshot): Compaction | null {
  const diff = snapshot.compaction_diff;
  // The answer of the server may carry an absent part as null, so both count as none.
  if (diff === undefined || diff === null) return null;
  return {
    pinnedMatch: diff.all_pinned_match,
    mismatched: diff.mismatched_fields,
    dropped: diff.dropped_items,
    summarized: diff.summarized_items,
  };
}

export interface Ran {
  readonly hookId: string;
  readonly event: string;
  readonly status: string;
  readonly decision: string | null;
  readonly ms: number;
}

/** The hooks of the turn, in the order in which they ran. */
export function hooksOf(snapshot: TurnSnapshot): readonly Ran[] {
  return snapshot.hooks_executed.map((hook) => ({
    hookId: hook.hook_id,
    event: hook.event,
    status: hook.status,
    decision: hook.decision?.action ?? null,
    ms: hook.duration_ms,
  }));
}
