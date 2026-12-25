/**
 * Who gets the room of the window (plan 7.3, H6). Room is kept in a fixed order: the rules that must hold, the state of the
 * task with its checks, the answer and the tools, the essential how-to rules, and then evidence by its rank. It happens
 * when a session begins and at a compaction. In between the context only grows.
 *
 * What does not fit is named. Something essential is never left out or cut: then there is an error that says what could be
 * done, and the user decides.
 */
import type { ContractTypes } from "@harness/protocol";
import type { TokenCounter } from "../counting/counter.ts";
import { ContextError } from "../errors.ts";

export type SlotBudgets = ContractTypes["SlotBudgets"];
export type ContextUsage = ContractTypes["ContextUsage"];
export type Slot = keyof SlotBudgets;

/** The order of plan 7.3. The answer comes before the how-to rules, so that no rule leaves the model without a word. */
export const SLOT_ORDER = [
  "system",
  "working",
  "output_reserve",
  "procedural",
  "skills",
  "history",
] as const satisfies readonly Slot[];

export interface SlotItem {
  readonly id: string;
  readonly slot: Exclude<Slot, "output_reserve">;
  readonly text: string;
  /** The task would go wrong without it. */
  readonly essential: boolean;
  /** Among the others the higher rank comes first. */
  readonly rank?: number;
}

export interface Omitted {
  readonly id: string;
  readonly slot: Slot;
  readonly tokens: number;
}

export interface Reservation {
  readonly window: number;
  readonly budgets: SlotBudgets;
  /** Tokens in each slot, as upper bounds. */
  readonly usage: ContextUsage;
  /** Room that nobody has taken. */
  readonly left: number;
  readonly included: readonly SlotItem[];
  /** What did not fit, for the user to see. */
  readonly omitted: readonly Omitted[];
}

/** What a user can do when something essential does not fit. */
export type RoomChoice =
  | { readonly choice: "narrow_task" }
  | { readonly choice: "larger_context"; readonly tokens: number }
  | { readonly choice: "larger_slot"; readonly slot: Slot; readonly tokens: number };

export class NoRoomError extends ContextError {
  /** The ID of what does not fit, or the slot itself for the answer. */
  readonly item: string;
  readonly slot: Slot;
  readonly choices: readonly RoomChoice[];

  constructor(item: string, slot: Slot, choices: readonly RoomChoice[]) {
    super("ERR_CONTEXT_ESSENTIAL", `${item} is essential and does not fit into the part ${slot}`);
    this.item = item;
    this.slot = slot;
    this.choices = choices;
  }
}

export interface ReserveInput {
  /** Tokens that the model takes at once. */
  readonly window: number;
  readonly budgets: SlotBudgets;
  readonly items: readonly SlotItem[];
  readonly counter: TokenCounter;
}

export async function reserve(input: ReserveInput): Promise<Reservation> {
  const { window, budgets } = input;
  const usage: Record<Slot, number> = {
    system: 0,
    procedural: 0,
    working: 0,
    skills: 0,
    history: 0,
    output_reserve: 0,
  };
  const included: SlotItem[] = [];
  const omitted: Omitted[] = [];
  let left = window;
  for (const slot of SLOT_ORDER) {
    if (slot === "output_reserve") {
      const wanted = budgets.output_reserve;
      if (wanted > left) throw new NoRoomError(slot, slot, choices(slot, window, wanted - left, 0));
      usage.output_reserve = wanted;
      left -= wanted;
      continue;
    }
    for (const item of inOrder(input.items.filter((given) => given.slot === slot))) {
      const tokens = await tokensOf(item, input.counter);
      const over = usage[slot] + tokens - budgets[slot];
      if (tokens <= left && over <= 0) {
        usage[slot] += tokens;
        left -= tokens;
        included.push(item);
      } else if (item.essential) {
        throw new NoRoomError(
          item.id,
          slot,
          choices(slot, window, tokens - left, over > 0 ? usage[slot] + tokens : 0),
        );
      } else {
        omitted.push({ id: item.id, slot, tokens });
      }
    }
  }
  return { window, budgets, usage, left, included, omitted };
}

/** Essential things first, then by rank. Equal ones stay in the order in which they came. */
function inOrder(items: readonly SlotItem[]): SlotItem[] {
  const weight = (item: SlotItem) => (item.essential ? Number.POSITIVE_INFINITY : (item.rank ?? 0));
  return [...items].sort((a, b) => (weight(a) === weight(b) ? 0 : weight(b) - weight(a)));
}

async function tokensOf(item: SlotItem, counter: TokenCounter): Promise<number> {
  const counted = await counter.count(item.text);
  if (!counted.available) {
    throw new ContextError(
      "ERR_COUNT_UNAVAILABLE",
      `nobody can say how much room ${item.id} takes: ${counted.reason}`,
    );
  }
  return counted.count.upper_bound;
}

/** `missing` tokens are missing in the window, and the slot would have to hold `needed` when it is the slot that is full. */
function choices(slot: Slot, window: number, missing: number, needed: number): RoomChoice[] {
  return [
    { choice: "narrow_task" },
    ...(missing > 0 ? [{ choice: "larger_context", tokens: window + missing } as const] : []),
    ...(needed > 0 ? [{ choice: "larger_slot", slot, tokens: needed } as const] : []),
  ];
}

export type CompactionPolicy = ContractTypes["CompactionPolicy"];

/** The room while the session runs. It only fills up. */
export class Room {
  readonly #reservation: Reservation;
  #grown = 0;

  constructor(reservation: Reservation) {
    this.#reservation = reservation;
  }

  /** Tokens that the next request needs at most, with the answer. */
  get used(): number {
    return this.#reservation.window - this.#reservation.left + this.#grown;
  }

  /** Tokens that nobody has taken, or below zero what the next request has too many. */
  get left(): number {
    return this.#reservation.left - this.#grown;
  }

  get usage(): ContextUsage {
    const { usage } = this.#reservation;
    return { ...usage, history: usage.history + this.#grown };
  }

  /** Takes the room for a new message. The room of the answer is not given away. */
  grow(upperBound: number): void {
    if (upperBound > this.left) {
      throw new ContextError(
        "ERR_CONTEXT_FULL",
        "the conversation does not fit any more; compact it",
      );
    }
    this.#grown += upperBound;
  }

  /** The point at which the policy wants a compaction, which is early enough to work beside the user. */
  shouldCompact(policy: CompactionPolicy): boolean {
    return this.used >= this.#reservation.window * policy.trigger_ratio;
  }
}
