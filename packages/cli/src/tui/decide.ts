/**
 * What the person decides about the changes of the harness, on the screen and with one key: `/undo`, `/evolve approve` and `/evolve reject`
 * (plan §7.4, §10.4, H13). Everything that the word brings is shown first.
 */
import { type AnyChange, isLesson } from "@harness/bff/wire";
import { handedOver, proposalOf } from "../commands/learn.ts";
import { aboutOf, afterYes, idOf, whatOf } from "../history/about.ts";
import { readable, sayNo, sayYes, waiting } from "../history/approval.ts";
import { checkLines, findChange } from "../history/changes.ts";
import { languageOf } from "../history/language.ts";
import { fileLines } from "../history/lines.ts";
import { laterLines, takeBack, undoOf } from "../history/undo.ts";
import { type Words, wordsIn } from "../history/words.ts";
import type { Desk } from "./desk.ts";
import { themeOf } from "./theme.ts";

type Typed = readonly string[];

export async function undo(desk: Desk, [typed]: Typed): Promise<void> {
  const words = wordsOf(desk);
  if (typed === undefined) return desk.say(words.nameOne("undo"));
  const owner = await desk.kernel.owner();
  const change = await findChange(owner, typed, words, ["promoted", "canary"]);
  const wish = await undoOf(owner, change, words);
  const { later } = wish;
  const title = later.length === 0 ? words.askUndo : words.askUndoAll;
  const text = later.length === 0 ? null : laterLines(later, words).join("\n");
  if (!(await agrees(desk, change, title, text))) return;
  const { isEdited } = await takeBack(owner, wish, undefined, words);
  if (isEdited) desk.view.note(words.edited, "bad");
  else desk.view.note(`${words.undone(whatOf(change, words))}. ${words.undoneNow}`, "good");
}

/** `/learn yes`: a lesson is named by the two words that its proposal prints, and it is shown and asked about like any other change. */
export async function approveLesson(desk: Desk, [artifact_id, digest]: Typed): Promise<void> {
  const words = wordsOf(desk);
  if (artifact_id === undefined || digest === undefined) return desk.say(words.learn.which);
  const found = await desk.command(async (stop) => {
    const invocation = desk.paper("human", stop).invocation();
    const proposal = await proposalOf(invocation, artifact_id, digest);
    if (!isLesson(proposal))
      for (const line of handedOver(proposal, words.learn)) invocation.output.note(line);
    return proposal;
  });
  if (isLesson(found)) await approve(desk, [idOf(found)]);
}

export async function approve(desk: Desk, [typed]: Typed): Promise<void> {
  const words = wordsOf(desk);
  if (typed === undefined) return desk.say(words.nameOne("evolve approve"));
  const owner = await desk.kernel.owner();
  const found = await readable(owner, desk.kernel.appHome, typed, words);
  const { proposal: change, decision, files } = found;
  const look = themeOf({ width: desk.front.look().width, colors: "none" });
  const lines = [
    ...(await fileLines(files, words, look)),
    "",
    ...checkLines(change, decision, languageOf(desk.env), look),
  ];
  if (!(await agrees(desk, change, words.askYes, lines.join("\n")))) return;
  const story = await sayYes(owner, change, words);
  desk.view.note(`${words.accepted(whatOf(change, words))}. ${afterYes(story, words)}`, "good");
}

export async function reject(desk: Desk, [typed]: Typed): Promise<void> {
  const words = wordsOf(desk);
  if (typed === undefined) return desk.say(words.nameOne("evolve reject"));
  const owner = await desk.kernel.owner();
  const change = await waiting(owner, typed, words, { isNo: true });
  if (!(await agrees(desk, change, words.askNo, null))) return;
  await sayNo(owner, change, undefined, words);
  desk.view.note(words.refusedNow(whatOf(change, words)), "good");
}

const wordsOf = (desk: Desk): Words => wordsIn(languageOf(desk.env));

/** Nothing happens without a clear yes, and the person hears that. */
async function agrees(
  desk: Desk,
  change: AnyChange,
  title: string,
  text: string | null,
): Promise<boolean> {
  const words = wordsOf(desk);
  const rows = aboutOf(change, words).map(([name, text]) => ({ name, text }));
  const shown = {
    runId: idOf(change),
    ...{ title, rows: () => rows, change: null, text },
  };
  const yes = await desk.ask(shown, new AbortController().signal);
  if (yes !== true) desk.say(words.unchanged);
  return yes === true;
}
