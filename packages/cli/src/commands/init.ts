/** `init`: an AGENTS.md out of what the files of the project say (extras 3). No model is asked, so nothing in it is a guess. */
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { count } from "../show/look.ts";
import { projectAt } from "../work/project.ts";
import { type Fact, factsOf, type Part } from "../work/project-facts.ts";

const FILE = "AGENTS.md";
/** The model reads the file at the beginning of each task, so each line costs. */
const MOST_LINES = 60;
const MOST_BYTES = 512 * 1024;
const NOTHING = "nothing was written";

const HEAD = `# For agents that work in this project

Read out of the files that each line names. Correct what is wrong, and add what no file says: why something is as it is, and what must not happen.`;
const MORE = "## Read out of the files of the project";

export const init: Command = {
  name: "init",
  places: [],
  options: {
    project: { type: "string", short: "C" },
    yes: { type: "boolean", short: "y" },
  },
  summary: `write an ${FILE} out of what the files of the project say`,
  help: `Reads the manifests, the scripts, the workflows and the settings of the project, and shows an ${FILE} of at most ${MOST_LINES} lines. Each line names
the file that says so. No model is asked, and it costs nothing. You see the text before you are asked, and nothing is written without a yes.
An ${FILE} that is there keeps every word: what neither it nor a CLAUDE.md beside it says is added at its end.
  -C, --project DIR   the project (the folder you are in)
  -y, --yes           do not ask. Without a terminal and without --yes it only shows the text`,
  async run(invocation) {
    const { given, io, output } = invocation;
    const { root } = (await projectAt(textOf(given, "project") ?? io.cwd, io.env)).ref;
    const place = join(root, FILE);
    const old = await textAt(place);
    const known = `${old ?? ""}\n${(await textAt(join(root, "CLAUDE.md"), true)) ?? ""}`;
    const parts = missing(await factsOf(root), known);
    const lines = linesOf(parts, old !== null);
    const said = { file: FILE, root, lines };
    if (parts.length === 0) {
      const why =
        old === null ? "no file here says anything that belongs there" : "it is all there";
      output.result({ ...said, lines: [], written: false }, () => `nothing to add: ${why}`);
      return EXIT.success;
    }
    const text = `${lines.join("\n")}\n`;
    if (given.options.yes !== true && !hasPerson(io)) {
      output.result({ ...said, written: false }, () => text.trimEnd());
      output.note(
        `${NOTHING}. With --yes this ${old === null ? "becomes" : "goes to the end of"} ${FILE}`,
      );
      return EXIT.success;
    }
    if (given.options.yes !== true) {
      output.note(text.trimEnd());
      const question = old === null ? `Write this as ${FILE}?` : `Add this at the end of ${FILE}?`;
      if (!(await askYes(io, question, NOTHING))) throw new PersonNeeded(NOTHING);
    }
    await write(place, old, text);
    output.result(
      { ...said, written: true },
      () =>
        `${FILE}: ${count(lines.length, "line")} ${old === null ? "written" : "added"}. The next task reads it`,
    );
    return EXIT.success;
  },
};

/** What no text tells an agent yet. */
const missing = (parts: readonly Part[], known: string): Part[] =>
  parts
    .map(({ title, facts }) => ({
      title,
      facts: facts.filter(({ words }: Fact) => !words.some((word) => known.includes(word))),
    }))
    .filter(({ facts }) => facts.length > 0);

/** Every part keeps its first lines when there are too many. */
function linesOf(parts: readonly Part[], isMore: boolean): string[] {
  const head = (isMore ? MORE : HEAD).split("\n");
  const mark = isMore ? "###" : "##";
  let left = MOST_LINES - head.length - 3 * parts.length;
  const taken = parts.map(() => 0);
  while (left > 0 && parts.some(({ facts }, at) => (taken[at] ?? 0) < facts.length))
    for (const [at, { facts }] of parts.entries())
      if (left > 0 && (taken[at] ?? 0) < facts.length) {
        taken[at] = (taken[at] ?? 0) + 1;
        left -= 1;
      }
  return [
    ...head,
    ...parts.flatMap(({ title, facts }, at) => [
      "",
      `${mark} ${title}`,
      "",
      ...facts.slice(0, taken[at]).map(({ line }) => `- ${line}`),
    ]),
  ];
}

/** Null when nothing is there. With `isOther` a file that nobody can read is as good as none. */
async function textAt(place: string, isOther = false): Promise<string | null> {
  try {
    const file = await open(
      place,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const about = await file.stat();
      if (about.isFile() && about.size <= MOST_BYTES) return await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || isOther) return null;
    if (code !== "ELOOP") throw error;
  }
  if (isOther) return null;
  throw new UsageError(`${FILE} is no plain file of this project, so nothing is written there`);
}

/** Nothing that is there changes: a new file is made only where none is, and an old one gets lines at its end. */
async function write(place: string, old: string | null, text: string): Promise<void> {
  const isOther = new UsageError(`${FILE} has changed since you were asked, and ${NOTHING}`);
  if (old === null)
    return writeFile(place, text, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "EEXIST" ? isOther : error;
    });
  if ((await textAt(place)) !== old) throw isOther;
  const file = await open(place, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    await file.writeFile(`${old.endsWith("\n") ? "\n" : "\n\n"}${text}`);
  } finally {
    await file.close();
  }
}
