/** `/status`: what the first screen says, as it is now, with the conversation and what its task has used (extras 3). */
import { type Row, rowLines } from "../art/card.ts";
import { VERSION } from "../version.ts";
import { effortWords } from "../work/effort.ts";
import { NO_STYLE } from "../work/style.ts";
import type { Desk } from "./desk.ts";
import { answersOf, hasPriceIn, vitalsOf } from "./first.ts";
import { budgetLine } from "./strip.ts";
import { styleNow } from "./style.ts";
import { themeOf } from "./theme.ts";

/** Asks the files and the kernel once more, and then tells it. */
export async function statusOf(desk: Desk): Promise<string> {
  await desk.askAgain();
  const { facts } = desk;
  if (facts === null) return "";
  const effort = facts.model === null ? null : effortWords(facts.model, desk.choices.effort);
  const style = await styleNow(desk);
  const rows: Row[] = [
    { name: "conversation", text: conversationText(desk) },
    ...answersOf(facts, Date.now()),
    ...(desk.view.runId === null ? [] : [{ name: "used", text: usedText(desk) }]),
    ...vitalsOf(facts),
    ...(effort === null ? [] : [{ name: "effort", text: effort }]),
    ...(style.name === NO_STYLE ? [] : [{ name: "style", text: style.name }]),
    { name: "version", text: VERSION },
  ];
  const look = desk.front.look();
  return rowLines(rows, look.width, look).join("\n");
}

function conversationText({ sessionId, place }: Desk): string {
  if (sessionId === null) return "begins with its first task";
  const id = sessionId.slice(0, 20);
  return place?.name == null ? `${id} · /name gives it a name` : `${place.name} · ${id}`;
}

/** What the newest task on the screen has used, beside what it may use. */
function usedText({ view, caps, facts, place }: Desk): string {
  const { spent, context } = view;
  const [elapsedMs, hasPrice] = [view.elapsedMs(Date.now()), hasPriceIn({ facts, place })];
  return budgetLine({ spent, caps, elapsedMs, hasPrice, context }, themeOf(WIDE));
}

/** The page breaks the line. */
const WIDE = { width: 200, colors: "none" } as const;
