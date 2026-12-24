/**
 * What the board knows, made from its changes one after the other (plan §8.3). The changes are events of the run that leads the task, so the
 * board is the same after a crash, and everybody who follows that run sees it.
 */
import { OrchestratorError } from "../errors.ts";
import type { WayChoice } from "../way.ts";
import type { Card } from "./card.ts";

export type CardState =
  /** Nobody works on it. */
  | "waiting"
  | "working"
  /** Its work is there and nobody has looked at it yet. */
  | "handed_in"
  /** Its work is a part of the whole. */
  | "accepted"
  /** Nobody tries it again. */
  | "given_up"
  /** Nobody knows what became of something that it did. A person has to look. */
  | "uncertain";

export interface Owner {
  readonly run_id: string;
  /** Null until the kernel has begun the run. */
  readonly lease_epoch: number | null;
  /** The conversation of the worker. */
  readonly session_id: string | null;
  readonly folder: string | null;
  readonly branch: string | null;
  /** The commit with which its copy began. */
  readonly base: string | null;
}

export interface Note {
  readonly card: string;
  readonly text: string;
}

export interface CardNow {
  readonly card: Card;
  readonly state: CardState;
  /** Whoever works on it, or did last. */
  readonly owner: Owner | null;
  /** How many workers have taken it, also those whose run never began. Each one has a copy with this number. */
  readonly takes: number;
  /** Workers whose work did not become a part of the whole. */
  readonly failures: number;
  /** Why the last one failed. Null for work of which nobody has found anything wrong yet. */
  readonly why: string | null;
  /** The work that was handed in last, as a commit. Null when nothing was changed. */
  readonly commit: string | null;
  readonly files: readonly string[];
  /** What the worker has answered. */
  readonly answer: string;
}

export interface BoardState {
  readonly way: WayChoice | null;
  readonly cards: readonly CardNow[];
  readonly notes: readonly Note[];
  /** Why one agent does the rest by itself, or null. */
  readonly alone: string | null;
  /** Runs that are no part: a plan, a review, or a step of a script. By their keys. */
  readonly steps: ReadonlyMap<string, StepNow>;
}

export interface StepNow {
  /** The run that does it, or null for a step without one. */
  readonly run_id: string | null;
  /** Null as long as it has not ended. */
  readonly result: StepResult | null;
}

/** What a step has given. It is small: long texts are shortened before they come here. */
export interface StepResult {
  readonly ok: boolean;
  readonly text: string;
  /** The conversation of its run. */
  readonly session_id: string | null;
}

export type Change =
  | ({ readonly change: "way" } & WayChoice)
  | { readonly change: "card"; readonly card: Card }
  | ({ readonly change: "take"; readonly card: string } & Pick<
      Owner,
      "run_id" | "folder" | "branch" | "base"
    >)
  | {
      readonly change: "begin";
      readonly card: string;
      readonly run_id: string;
      readonly lease_epoch: number;
      readonly session_id: string;
    }
  | {
      readonly change: "hand_in";
      readonly card: string;
      readonly run_id: string;
      readonly commit: string | null;
      readonly files: readonly string[];
      readonly answer: string;
      /** Why the worker itself has no success, or null. Its work is kept in both cases. */
      readonly why: string | null;
    }
  /** `commit` is the one in which the whole has the work. */
  | { readonly change: "accept"; readonly card: string; readonly commit: string | null }
  /** Somebody else tries. `failed` is false when the worker never began, or was stopped together with the whole task. */
  | {
      readonly change: "return";
      readonly card: string;
      readonly why: string;
      readonly failed: boolean;
    }
  | { readonly change: "give_up"; readonly card: string; readonly why: string }
  | { readonly change: "uncertain"; readonly card: string; readonly why: string }
  | { readonly change: "note"; readonly card: string; readonly text: string }
  | { readonly change: "alone"; readonly why: string }
  | { readonly change: "step"; readonly key: string; readonly run_id: string }
  | { readonly change: "step_end"; readonly key: string; readonly result: StepResult };

export const EMPTY: BoardState = { way: null, cards: [], notes: [], alone: null, steps: new Map() };

/** From which states a change of a card can come. */
const FROM: Readonly<Record<string, readonly CardState[]>> = {
  take: ["waiting"],
  begin: ["working"],
  hand_in: ["working"],
  accept: ["handed_in"],
  return: ["working", "handed_in"],
  give_up: ["working", "handed_in"],
  uncertain: ["working"],
};
/** Where the work of a card has ended, however it did. */
const ENDED: readonly CardState[] = ["accepted", "given_up", "uncertain"];

export const hasEnded = ({ state }: Pick<CardNow, "state">): boolean => ENDED.includes(state);

export function cardOn(board: BoardState, id: string): CardNow {
  const found = board.cards.find(({ card }) => card.id === id);
  if (found === undefined) throw wrong(`there is no part ${id}`);
  return found;
}

/** Whether somebody can begin with it now. */
export function isReady(board: BoardState, id: string): boolean {
  const { card, state } = cardOn(board, id);
  return (
    state === "waiting" &&
    card.after.every((other) => cardOn(board, other).state === "accepted") &&
    card.behind.every((other) => hasEnded(cardOn(board, other)))
  );
}

/** Whether something that it builds on will never be there. */
export function isStuck(board: BoardState, id: string): boolean {
  const { card } = cardOn(board, id);
  return card.after.some((other) => {
    const { state } = cardOn(board, other);
    return (hasEnded({ state }) && state !== "accepted") || isStuck(board, other);
  });
}

/** The board after a change, or an error when the change cannot be. */
export function after(board: BoardState, change: Change): BoardState {
  switch (change.change) {
    case "way": {
      if (board.way !== null) throw wrong("the way of working is chosen once");
      const { change: _, ...way } = change;
      return { ...board, way };
    }
    case "card": {
      const { card } = change;
      if (board.cards.some((one) => one.card.id === card.id))
        throw wrong(`the part ${card.id} is there already`);
      for (const other of [...card.after, ...card.behind]) cardOn(board, other);
      const fresh: CardNow = {
        ...{ card, state: "waiting", owner: null, takes: 0, failures: 0, why: null },
        ...{ commit: null, files: [], answer: "" },
      };
      return { ...board, cards: [...board.cards, fresh] };
    }
    case "note": {
      cardOn(board, change.card);
      const { card, text } = change;
      return { ...board, notes: [...board.notes, { card, text }] };
    }
    case "alone":
      return { ...board, alone: board.alone ?? change.why };
    case "step":
    case "step_end": {
      const { key } = change;
      const before = board.steps.get(key);
      if (before != null && before.result !== null) throw wrong(`the step ${key} has ended`);
      const now: StepNow =
        change.change === "step"
          ? { run_id: change.run_id, result: null }
          : { run_id: before?.run_id ?? null, result: change.result };
      return { ...board, steps: new Map([...board.steps, [key, now]]) };
    }
    default: {
      const now = cardOn(board, change.card);
      const next = cardAfter(board, now, change);
      return { ...board, cards: board.cards.map((one) => (one === now ? next : one)) };
    }
  }
}

type CardChange = Extract<Change, { readonly card: string }>;

function cardAfter(
  board: BoardState,
  now: CardNow,
  change: Exclude<CardChange, { change: "note" }>,
): CardNow {
  const { id } = now.card;
  if (!FROM[change.change]?.includes(now.state))
    throw wrong(`the part ${id} is ${now.state}, so nobody can ${change.change} it`);
  if ("run_id" in change && change.change !== "take" && change.run_id !== now.owner?.run_id)
    throw wrong(`the part ${id} belongs to another run`);
  switch (change.change) {
    case "take": {
      if (!isReady(board, id)) throw wrong(`the part ${id} has to wait for another one`);
      const { run_id, folder, branch, base } = change;
      const owner = { run_id, folder, branch, base, lease_epoch: null, session_id: null };
      return { ...now, state: "working", owner, takes: now.takes + 1 };
    }
    case "begin": {
      const { lease_epoch, session_id } = change;
      if (now.owner === null) throw wrong(`nobody works on the part ${id}`);
      return { ...now, owner: { ...now.owner, lease_epoch, session_id } };
    }
    case "hand_in": {
      const { commit, files, answer, why } = change;
      return { ...now, state: "handed_in", commit, files, answer, why };
    }
    case "accept":
      return { ...now, state: "accepted", commit: change.commit, why: null };
    case "return":
      // Of a worker that has not failed the next one hears nothing new.
      return change.failed
        ? { ...now, state: "waiting", why: change.why, failures: now.failures + 1 }
        : { ...now, state: "waiting" };
    case "give_up":
      return { ...now, state: "given_up", why: change.why, failures: now.failures + 1 };
    case "uncertain":
      return { ...now, state: "uncertain", why: change.why };
  }
}

const wrong = (why: string) => new OrchestratorError("ERR_BOARD", why);
