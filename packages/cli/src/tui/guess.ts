/**
 * `/guess` (f-more §4): after a task that ended well the model says what the person may want to say next. It is one request more, beside the
 * conversation as `/aside` is, so nobody gets one before they have asked for it. Its words only stand in the empty line: they are the words of
 * a model until the person has taken and sent them.
 */
import { oneLine, visible } from "@harness/tools";
import { UsageError } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import { answerBeside } from "./aside.ts";
import type { Desk } from "./desk.ts";
import { rememberTerminal } from "./settings.ts";

const MOST_LETTERS = 200;
const WORDS =
  "Write the one message that the person will most likely send next in this conversation, as they would write it and in the language in which they write here, in at most 12 words. Give only the message. When nothing is likely, answer with -";

/** The guess in an answer, or null. A command, a line for the shell and a file would do more than say something, so they are none. */
export function guessIn(answer: string): string | null {
  const [first = ""] = visible(answer)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const words = first.replace(/^["'`“«]+|["'`”»]+$/gu, "").trim();
  if (!/[\p{L}\p{N}]/u.test(words) || /^[/!]|@/u.test(words)) return null;
  return [...words].length > MOST_LETTERS ? null : oneLine(words, MOST_LETTERS);
}

export async function guessNext(desk: Desk, stop: AbortSignal): Promise<string | null> {
  const { answer = "" } = await answerBeside(desk, WORDS, desk.paper("json", stop, "none"));
  return guessIn(answer);
}

const SAID = {
  en: {
    takes: "/guess takes on or off, or nothing for the other one",
    on: "guesses are on: one request more after each task that ended well, counted like every other one. Tab takes the grey words, any other key drops them",
    off: "guesses are off",
  },
  el: {
    takes: "Το /guess παίρνει on ή off, ή τίποτα για το άλλο από τα δύο",
    on: "οι προτάσεις άνοιξαν: ένα αίτημα ακόμη μετά από κάθε εργασία που τελείωσε καλά, και μετριέται όπως όλα. Το Tab παίρνει τα γκρι λόγια, κάθε άλλο πλήκτρο τα διώχνει",
    off: "οι προτάσεις έκλεισαν",
  },
} as const;

/** `/guess`: remembered in terminal.json. */
export async function guess(desk: Desk, [typed, ...more]: readonly string[]): Promise<void> {
  const words = SAID[languageOf(desk.env)];
  if (more.length > 0 || !["on", "off", undefined].includes(typed))
    throw new UsageError(words.takes);
  const isOn = typed === undefined ? !desk.view.guesses : typed === "on";
  await desk.inTurnOfFile(() => rememberTerminal(desk.kernel.appHome, "guess", isOn));
  desk.view.guesses = isOn;
  if (!isOn) desk.dropGuess();
  desk.view.note(isOn ? words.on : words.off);
}
