/**
 * Parallel workers (plan §8.3, H4). The parts come from the person or from a planner. When they do not work out, one agent does the rest, on top
 * of everything that was accepted.
 */
import type { Lead, Leading, TaskContract } from "@harness/runtime";
import { TaskOver } from "@harness/runtime";
import type { Board } from "../board/board.ts";
import { type Card, inOrder, type NewCard, REST } from "../board/card.ts";
import { Crew } from "../crew/crew.ts";
import type { Hands } from "../crew/hands.ts";
import { summaryText } from "../crew/words.ts";
import { OrchestratorError } from "../errors.ts";
import { lookWith } from "../external/look.ts";
import { commandsOf, type RunCommand, stageJudge } from "../lead/judge.ts";
import { Steps } from "../lead/steps.ts";
import type { JoinJournal } from "../stage/journal.ts";
import type { Stage } from "../stage/stage.ts";
import { WORK_FAILED } from "./planned.ts";
import { cardsOf, isClear, partsIn, splitStep } from "./split.ts";

export interface ParallelOptions {
  readonly contract: TaskContract;
  readonly hands: Hands;
  readonly stage: Stage;
  readonly command: RunCommand;
  /** The parts that the person has named, or null when a planner has to find them. */
  readonly parts: readonly NewCard[] | null;
  readonly width: number;
  readonly note: (text: string) => void;
  /** Where each join of a part is written down for a rewind of the task. Without it a join is not written down. */
  readonly journal?: JoinJournal;
}

export async function parallel(
  at: Leading,
  board: Board,
  options: ParallelOptions,
): ReturnType<Lead> {
  const { contract, stage, parts } = options;
  const crew = crewFor(at, board, options);
  if (parts !== null) await onto(board, inOrder(parts));
  else if (board.state.cards.length === 0 && board.state.alone === null) {
    const { cards, why } = await split(at, board, options);
    if (cards.length > 0) await onto(board, cards);
    else await board.write({ change: "alone", why });
  }
  // Whoever goes on after a crash finds the parts, and maybe the rest, on the board.
  await crew.work();
  mustBeKnown(board);
  const open = board.state.cards.filter(
    ({ card, state }) => card.id !== REST && state !== "accepted",
  );
  const isLeft = open.length > 0 || board.state.cards.length === 0;
  const problem = isLeft ? partsLeft(open.map(({ card }) => card.id)) : await at.check();
  if (problem !== null || board.state.alone !== null) {
    if (!board.state.cards.some(({ card }) => card.id === REST)) {
      await at.goOn();
      if (board.state.alone === null) await board.write({ change: "alone", why: problem ?? "" });
      const why = board.state.alone ?? problem ?? "";
      await onto(board, [restCard(contract, why)]);
      await crew.work();
      mustBeKnown(board);
    }
  }
  const text = summaryText(board.state);
  // The checks of the task have the last word. A person reads here what came of each part.
  options.note(`everything that was accepted is on the branch ${stage.branch}`);
  const rest = board.state.cards.find(({ card }) => card.id === REST);
  // Nobody comes after the one who does the rest.
  const isOpen = rest !== undefined && rest.state !== "accepted";
  return { text, isSaid: false, ...(isOpen ? { left: WORK_FAILED } : {}) };
}

/** One agent with the rights of the whole task. */
export const restCard = (contract: TaskContract, why: string): Card => ({
  ...{ id: REST, title: "everything that is left", goal: why },
  ...{ scope: contract.editable_scope, done: commandsOf(contract.acceptance_checks) },
  ...{ after: [], behind: [] },
});

export function crewFor(
  at: Pick<Leading, "signal">,
  board: Board,
  { contract, hands, stage, command, width, note, journal }: Omit<ParallelOptions, "parts">,
): Crew {
  const judge = stageJudge(stage, commandsOf(contract.acceptance_checks), command);
  const { signal } = at;
  const look = lookWith(new Steps({ board, hands, signal }), stage, contract);
  return new Crew({
    goal: contract.goal,
    board,
    stage,
    hands,
    judge,
    look,
    width,
    note,
    signal,
    ...(journal === undefined ? {} : { journal }),
  });
}

/** Puts parts on the board that are not there yet. */
export async function onto(board: Board, cards: readonly Card[]): Promise<void> {
  for (const card of cards)
    if (!board.state.cards.some((one) => one.card.id === card.id))
      await board.write({ change: "card", card });
}

/** Something has an end that nobody knows. Nobody works on top of that, and nobody does it again. */
export function mustBeKnown(board: Board): void {
  if (board.state.cards.some(({ state }) => state === "uncertain"))
    throw new TaskOver("failed", "effect_unknown");
}

const partsLeft = (ids: readonly string[]): string =>
  ids.length === 0
    ? "there are no parts"
    : `${ids.length === 1 ? "this part was" : "these parts were"} not done: ${ids.join(", ")}`;

async function split(
  at: Leading,
  board: Board,
  { contract, hands }: ParallelOptions,
): Promise<{ readonly cards: readonly Card[]; readonly why: string }> {
  const steps = new Steps({ board, hands, signal: at.signal });
  const { ok, text } = await steps.run("split", () => splitStep(contract));
  if (!ok) return { cards: [], why: `nobody could split the task: ${text}` };
  const parts = partsIn(text);
  if (parts === null) return { cards: [], why: "the split of the task could not be read" };
  try {
    const cards = inOrder(await cardsOf(parts, contract));
    return isClear(cards)
      ? { cards, why: "" }
      : { cards: [], why: "the task has no parts that can be done at the same time" };
  } catch (error) {
    if (!(error instanceof OrchestratorError)) throw error;
    return { cards: [], why: `the split of the task cannot be used: ${error.message}` };
  }
}
