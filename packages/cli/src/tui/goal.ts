/** `/goal`: the goal of this conversation. Before the first task it waits with the other choices, and the task takes it along (plan §7.6). */

import { readArguments } from "../arguments.ts";
import { doGoal, goal, goalAsk, goalText } from "../commands/goal.ts";
import type { Desk } from "./desk.ts";

export async function sayGoal(desk: Desk, words: readonly string[], rest: string): Promise<void> {
  // The words are a sentence and no arguments, except for the two that end it.
  const ends = words.length === 1 && (words[0] === "--done" || words[0] === "--drop");
  const { places, options } = ends ? readArguments(goal, words) : { places: [rest], options: {} };
  const ask = goalAsk(places, options);
  const look = desk.front.look();
  const { sessionId, choices } = desk;
  if (sessionId === null) {
    if (ask.end !== null) choices.aim = null;
    else if (ask.text !== null) choices.aim = ask.text;
    const aim =
      choices.aim === null ? null : { text: choices.aim, since: new Date().toISOString() };
    const did = ask.end ?? (ask.text === null ? "shown" : "set");
    return desk.view.page("goal", goalText({ session_id: "", goal: aim, said: null, did }, look));
  }
  const at = { appHome: desk.kernel.appHome, system: await desk.kernel.system() };
  desk.view.page("goal", goalText(await doGoal(at, sessionId, ask), look));
}
