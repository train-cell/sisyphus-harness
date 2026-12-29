/**
 * `memory`: the notes of a project from the terminal, as the page `/learn/memory` has them (plan §8, H12). Only a person makes a note count,
 * refuses it or has it forgotten, and only after its text was shown.
 */
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools";
import { numberOf, textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { YES } from "../history/ask.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { hitsText, notesText, noteText, noteWords } from "../show/notes.ts";
import { chooseProject } from "../work/choose.ts";
import {
  type Decision,
  decide,
  findNotes,
  listNotes,
  mustFit,
  noteNamed,
  seeNote,
  withMemory,
} from "../work/notes.ts";
import { USUAL } from "./history.ts";

const run = BRAND.command;
const PROJECT = { project: { type: "string", short: "C" } } as const;
const PROJECT_HELP =
  "  -C, --project DIR   the project whose notes are meant (the folder you are in)";
const MOST_HITS = 50;

export const memory: Command = {
  name: "memory",
  places: [],
  options: { ...PROJECT, limit: { type: "string" } },
  summary: "what the harness remembers of this project, and whether it may look into it",
  help: `The notes are files of yours in the folder memory of the app folder. Those that wait for your yes come first: no answer uses them before.
${PROJECT_HELP}
  --limit N           at most N notes (${USUAL})
${run} memory show NOTE reads one, ${run} memory find WORDS looks for words, and only you can say ${run} memory confirm NOTE,
${run} memory refuse NOTE or ${run} memory forget NOTE. A private note (ai: false, #noai, a folder private) is in no list.`,
  async run(invocation) {
    const { given, output, kernel, look, io } = invocation;
    const limit = numberOf(given, "limit") ?? USUAL;
    if (limit < 1) throw new UsageError("--limit takes at least 1");
    const { ref } = await chooseProject(invocation, textOf(given, "project"), "");
    const system = await kernel.system();
    const found = await withMemory(kernel.appHome, (program) =>
      listNotes(system, program, ref.project_id, limit),
    );
    const words = noteWords(languageOf(io.env));
    output.result({ project_id: ref.project_id, ...found }, () =>
      notesText(found, { words, project: ref, look }),
    );
    return EXIT.success;
  },
};

export const memoryShow: Command = {
  name: "memory show",
  places: ["NOTE"],
  options: PROJECT,
  summary: "one note of the memory, whole",
  help: `NOTE is its ID or the beginning of it, as ${run} memory shows it.
${PROJECT_HELP}`,
  async run(invocation) {
    const { given, output, kernel, look, io } = invocation;
    const project_id = await projectOf(invocation);
    const system = await kernel.system();
    const seen = await withMemory(kernel.appHome, async (program) =>
      seeNote(program, await noteNamed(system, program, project_id, given.places[0] ?? "")),
    );
    output.result(seen, () => noteText(seen, noteWords(languageOf(io.env)), look));
    return EXIT.success;
  },
};

export const memoryFind: Command = {
  name: "memory find",
  places: ["WORDS..."],
  options: { ...PROJECT, limit: { type: "string" } },
  summary: "look for words in the notes of this project, as a run does",
  help: `Accents, capitals and endings do not matter. A note that waits for your yes, has ended or is private is not found.
${PROJECT_HELP}
  --limit N           at most N notes (8, and at most ${MOST_HITS})`,
  async run(invocation) {
    const { given, output, kernel, look, io } = invocation;
    const asked = given.places.join(" ").trim();
    if (asked === "")
      throw new UsageError(`memory find needs WORDS. See: ${run} memory find --help`);
    const limit = numberOf(given, "limit") ?? 8;
    if (limit < 1 || limit > MOST_HITS) throw new UsageError(`--limit takes 1 to ${MOST_HITS}`);
    const project_id = await projectOf(invocation);
    // The memory program asks a kernel that is there, and starts none.
    await kernel.system();
    const hits = await withMemory(kernel.appHome, (program) =>
      findNotes(program, project_id, asked, limit),
    );
    const words = noteWords(languageOf(io.env));
    output.result({ words: asked, hits }, () => hitsText(hits, { words, asked, look }));
    return EXIT.success;
  },
};

export const memoryConfirm = deciding(
  "confirm",
  "say yes to a note that waits, so that it counts from now on",
  "Your yes is for the text that is shown. When the file changes afterwards, the note waits again.",
);
export const memoryRefuse = deciding(
  "refuse",
  "say no to a note that waits: no answer uses it",
  "The file stays in the folder, and the harness does not propose the same again under another name. --why keeps your reason with it.",
);
export const memoryForget = deciding(
  "forget",
  "forget a note, with its file",
  "The file goes, and everything that the search knows of it. It cannot be undone here. What may still have its words is named afterwards.",
);

function deciding(decision: Decision, summary: string, help: string): Command {
  return {
    name: `memory ${decision}`,
    places: ["NOTE"],
    options: {
      ...PROJECT,
      ...YES,
      ...(decision === "refuse" ? { why: { type: "string" } as const } : {}),
    },
    summary,
    help: `${help}
NOTE is its ID. The note is shown first and you are asked once: then the beginning of the ID is enough, too, because you read the whole one.
Where nobody sits, nothing happens without --yes, and only the whole ID counts.
${PROJECT_HELP}
  -y, --yes           says yes to what is shown`,
    run: (invocation) => decided(invocation, decision),
  };
}

async function decided(invocation: Invocation, decision: Decision): Promise<ExitCode> {
  const { given, output, kernel, look, io } = invocation;
  const words = noteWords(languageOf(io.env));
  const project_id = await projectOf(invocation);
  const system = await kernel.system();
  return withMemory(
    kernel.appHome,
    async (owner) => {
      const note = await noteNamed(system, owner, project_id, given.places[0] ?? "", {
        isWhole: given.options.yes === true || !hasPerson(io),
      });
      const seen = await seeNote(owner, note);
      mustFit(decision, seen);
      output.note(noteText(seen, words, look));
      if (given.options.yes !== true) {
        if (!hasPerson(io)) throw new PersonNeeded(words.addYes);
        if (!(await askYes(io, words.ask[decision], words.unchanged)))
          throw new PersonNeeded(words.unchanged);
      }
      const why = textOf(given, "why")?.trim();
      const more = await decide(
        owner,
        decision,
        seen,
        why === undefined || why === "" ? words.why : why,
      );
      output.result({ note_id: note, decision, explanation: more }, () =>
        [look.good(`✓ ${words.done[decision](oneLine(seen.title, 200))}`), more]
          .filter((line) => line !== "")
          .join("\n"),
      );
      return EXIT.success;
    },
    { asOwner: true },
  );
}

const projectOf = async (invocation: Invocation): Promise<string> =>
  (await chooseProject(invocation, textOf(invocation.given, "project"), "")).ref.project_id;
