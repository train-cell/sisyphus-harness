/** `/memory confirm`, `/memory refuse` and `/memory forget`: the note stands on the screen, and one key decides (plan §8, H13). */
import { oneLine, visible } from "@harness/tools";
import { UsageError } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import { noteFacts, noteWords } from "../show/notes.ts";
import { type Decision, decide, mustFit, noteNamed, seeNote, withMemory } from "../work/notes.ts";
import type { Desk } from "./desk.ts";

export async function decideNote(
  desk: Desk,
  decision: Decision,
  [typed]: readonly string[],
): Promise<void> {
  const words = noteWords(languageOf(desk.env));
  const project_id = desk.facts?.project?.ref.project_id;
  if (typed === undefined)
    throw new UsageError(`which note? /memory shows them: /memory ${decision} NOTE`);
  if (project_id === undefined)
    throw new UsageError("there is no project here, so it has no notes");
  const system = await desk.kernel.system();
  await withMemory(
    desk.kernel.appHome,
    async (owner) => {
      const seen = await seeNote(owner, await noteNamed(system, owner, project_id, typed));
      mustFit(decision, seen);
      const title = oneLine(seen.title, 200);
      const rows = [{ name: "note", text: title }].concat(
        noteFacts(seen, words).map(([name, text]) => ({ name, text })),
      );
      const shown = {
        runId: seen.note_id,
        title: words.ask[decision],
        rows: () => rows,
        change: null,
        text: visible(seen.body),
      };
      const yes = await desk.ask(shown, new AbortController().signal);
      if (yes !== true) return desk.say(words.unchanged);
      const more = await decide(owner, decision, seen, words.why);
      desk.view.note(words.done[decision](title), "good");
      if (more !== "") desk.view.note(more, "quiet");
    },
    { asOwner: true },
  );
}
