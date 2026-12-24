/** What the agents of a task are told. The words of the person come first and whole. What agents have written is marked as theirs. */
import { visible } from "@harness/tools";
import { REST } from "../board/card.ts";
import { type BoardState, type CardNow, cardOn } from "../board/state.ts";
import { endOf } from "../text.ts";

/** So much of the answers of others somebody reads at once. A model has to have room for its own work beside it. */
const MOST_LETTERS = 40_000;

export const quoted = (text: string): string =>
  visible(text)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/**
 * How long each text may be, so that all of them together have room. Whoever has said little is whole, and what that leaves is for the
 * others.
 */
export function shareOf(texts: readonly string[], room: number): number {
  let left = room;
  const lengths = texts.map(({ length }) => length).sort((one, other) => one - other);
  for (const [at, length] of lengths.entries()) {
    const share = Math.floor(left / (lengths.length - at));
    if (length > share) return share;
    left -= length;
  }
  return room;
}

const listed = (items: readonly string[]): string => items.map((one) => `- ${one}`).join("\n");

type Earlier = "none" | "there" | "gone";

/** `earlier` says whether the work of the last worker is in the copy of this one. */
export function errandText(
  whole: string,
  board: BoardState,
  now: CardNow,
  earlier: Earlier,
): string {
  const text =
    now.card.id === REST ? restText(whole, board, now.card.goal) : partText(whole, board, now);
  if (now.why === null) return text;
  return paragraphs(
    text,
    `Somebody has tried this before, and it was not taken:\n${quoted(now.why)}\n${EARLIER[earlier]}`,
  );
}

/** For the worker of one part. */
function partText(whole: string, board: BoardState, now: CardNow): string {
  const { card } = now;
  const others = board.cards.filter((one) => one.card.id !== card.id);
  const before = card.after.map((id) => cardOn(board, id)).filter(({ answer }) => answer !== "");
  const share = shareOf(
    before.map(({ answer }) => answer),
    MOST_LETTERS,
  );
  return paragraphs(
    `You do one part of a larger task. Your part is ${card.id}:\n${card.goal}`,
    card.scope.length === 0
      ? "You change nothing. Your answer is what the others get from you."
      : `You may change only these places:\n${listed(card.scope)}\nYou work in a copy of the project of your own. When you are done, your changes are joined with those of the others.`,
    card.done.length === 0
      ? ""
      : `Your part is done when these commands pass, also together with the work of the others:\n${listed(card.done)}`,
    `The whole task, for your understanding. The rest of it is not yours:\n${quoted(whole)}`,
    others.length === 0
      ? ""
      : `Others work on these parts:\n${listed(others.map((one) => `${one.card.id}: ${one.card.title}`))}\n${card.by === undefined ? "The tool board shows how they stand. Leave a short note there when another part needs to know something from you. " : ""}Do not wait for anybody.`,
    ...before.map(
      (one) =>
        `This is what the worker of ${one.card.id} has said about its part, which is there already:\n${quoted(endOf(one.answer, share))}`,
    ),
  );
}

const EARLIER = {
  none: "Nothing of that work is there.",
  there: "That work is in your copy as open changes. Correct it.",
  gone: "That work does not fit any more to what is there now, so your copy does not have it. Do the part again.",
} as const;

/** For the one agent that does the rest when the parts did not work out. */
function restText(whole: string, board: BoardState, why: string): string {
  const parts = board.cards.filter(({ card }) => card.id !== REST);
  const accepted = parts.filter(({ state }) => state === "accepted");
  const open = parts.filter(({ state }) => state !== "accepted");
  const line = ({ card, why: reason }: CardNow) =>
    `${card.id}: ${card.title}${reason === null ? "" : `. It was not taken: ${visible(reason)}`}`;
  return paragraphs(
    whole,
    `Several agents have worked on this in parts, and now you do the rest by yourself. This is why:\n${quoted(why)}`,
    accepted.length === 0
      ? "Nothing of their work was taken."
      : `These parts are in the project already. Keep them, and change them only where the task needs it:\n${listed(accepted.map(({ card }) => `${card.id}: ${card.title}`))}`,
    open.length === 0 ? "" : `These parts are still to do:\n${listed(open.map(line))}`,
  );
}

/** What became of the parts, for the conversation and for the person. */
export function summaryText(board: BoardState): string {
  const ends = board.cards.map(({ state, why, answer }) =>
    state === "accepted" ? answer : (why ?? ""),
  );
  const share = shareOf(ends, MOST_LETTERS);
  const said = board.cards.map(({ card, state }, at) => {
    const end = endOf(ends[at] ?? "", share);
    return `${card.id} (${state.replaceAll("_", " ")}): ${card.title}${end === "" ? "" : `\n${quoted(end)}`}`;
  });
  return said.join("\n\n");
}

export const titleOf = (goal: string): string => {
  const [line = ""] = goal.trim().split("\n");
  const letters = [...line];
  return letters.length > 80 ? `${letters.slice(0, 79).join("")}…` : line;
};

export const paragraphs = (...all: readonly string[]): string =>
  all.filter((text) => text !== "").join("\n\n");
