/** `config export` and `config import`: what a person has set up goes to another computer of theirs (f-more-2 §4). */
import { open, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { visible } from "@harness/tools";
import { askYes } from "../ask.ts";
import { codeOf } from "../cause.ts";
import type { Command } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hasPerson } from "../io.ts";
import {
  fileOf,
  filesIn,
  givesRight,
  type LeftOut,
  MOST_FILE_BYTES,
  type Packed,
  pack,
  sorted,
  unpack,
} from "../settings/moving.ts";
import { count, type Look } from "../show/look.ts";
import { everySign } from "../show/signs.ts";

const MOST_NAMED = 40;

const lines = (what: readonly LeftOut[], look: Look): string[] =>
  what.map(({ path, why }) => look.warn(`! ${everySign(path)} stays here: ${why}`));

/** Names for a person, and the number of the rest. */
const named = (paths: readonly string[]): string[] => [
  ...paths.slice(0, MOST_NAMED).map((path) => `  ${path}`),
  ...(paths.length > MOST_NAMED ? [`  … and ${paths.length - MOST_NAMED} more`] : []),
];

export const configExport: Command = {
  name: "config export",
  places: ["FILE"],
  options: {},
  summary:
    "your settings, instructions, skills, commands and notes as one file, for another computer of yours",
  help: `What you have written goes into FILE: the settings, SOUL.md, instructions, skills, commands, profiles, hooks and notes. There you read it in with
  ${BRAND.command} config import FILE
Never in it: a key, a yes that you have given here, the words that may not leave this computer, conversations and the record of the runs. A file with
something that looks like a key stays here and is named. The path of your home folder is taken out of the settings and put in again there.
A conversation goes by itself: ${BRAND.command} sessions export SESSION FILE --json. Only you can read FILE. It sends nothing.`,
  async run({ given, io, output, kernel, look }) {
    const typed = given.places[0] ?? "";
    const place = resolve(io.cwd, typed);
    const { files, leftOut } = await pack(kernel.appHome, io.env);
    if (files.length > 0)
      await writeNew(place, typed, fileOf(files, new Date().toISOString().slice(0, 10)));
    const paths = files.map(({ path }) => path);
    output.result({ file: files.length > 0 ? place : null, files: paths, left_out: leftOut }, () =>
      files.length === 0
        ? "There is nothing of yours to take along."
        : [`${count(files.length, "file")} in ${place}:`, ...named(paths)].join("\n"),
    );
    for (const line of lines(leftOut, look)) output.note(line);
    return EXIT.success;
  },
};

async function writeNew(place: string, typed: string, text: string): Promise<void> {
  try {
    const handle = await open(place, "wx", 0o600);
    try {
      await handle.writeFile(text);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (codeOf(error) === "EEXIST") throw new UsageError(`${typed} is there already`);
    if (codeOf(error) === "ENOENT") throw new UsageError(`${typed} is in no folder that is there`);
    throw error;
  }
}

export const configImport: Command = {
  name: "config import",
  places: ["FILE"],
  options: { yes: { type: "boolean" }, rights: { type: "boolean" } },
  summary: "brings in what `config export` has written on another computer, after you have seen it",
  help: `Nothing that is here is written over: a file with another text stays, and is named.
What gives a right, names an address or starts a program is shown whole, and asked about by itself: your rules, the sandbox, the models, the
servers, the limits. A hook still needs your yes (${BRAND.command} hooks approve), a fact among the notes too, and a key you type again
(${BRAND.command} key set NAME).
  --yes      writes the words without a question: instructions, skills, commands, notes, the look of the interface
  --rights   with --yes: also what gives a right`,
  async run({ given, io, output, kernel, look }) {
    const typed = given.places[0] ?? "";
    const files = filesIn(await textOfFile(resolve(io.cwd, typed), typed), io.env);
    const { fresh, same, different } = await sorted(kernel.appHome, files);
    const rights = fresh.filter(({ path }) => givesRight(path));
    const words = fresh.filter((one) => !rights.includes(one));
    const isYes = given.options.yes === true;
    if (given.options.rights === true && !isYes) throw new UsageError("--rights goes with --yes");
    for (const path of different)
      output.note(look.warn(`! ${path} is another one here, and stays as it is`));
    const chosen: Packed[] = [];
    if (words.length > 0) {
      output.note(
        [`${count(words.length, "file")} of words:`, ...named(words.map(({ path }) => path))].join(
          "\n",
        ),
      );
      if (!isYes && !hasPerson(io))
        throw new PersonNeeded("nobody can be asked here. Read the lines above and add --yes");
      if (!isYes && !(await askYes(io, `Write ${these(words.length)}?`, "nothing was written"))) {
        output.result(
          { written: [], same, different, waiting: fresh.map(({ path }) => path) },
          () => "Nothing was written.",
        );
        return EXIT.denied;
      }
      chosen.push(...words);
    }
    if (rights.length > 0) {
      output.note(
        [`${count(rights.length, "file")} that can give a right:`, ...rights.flatMap(shown)].join(
          "\n",
        ),
      );
      if (!isYes && !hasPerson(io))
        throw new PersonNeeded(
          "nobody can be asked here. Read the lines above and add --yes and --rights",
        );
      const isGiven = isYes
        ? given.options.rights === true
        : await askYes(
            io,
            `Write ${words.length > 0 ? `these ${rights.length} too` : these(rights.length)}?`,
            "nothing was written",
          );
      if (isGiven) chosen.push(...rights);
    }
    const failed = await unpack(kernel.appHome, chosen);
    const isWritten = ({ path }: Packed) => !failed.some((one) => one.path === path);
    const written = chosen.filter(isWritten).map(({ path }) => path);
    const waiting = fresh.filter((one) => !chosen.includes(one)).map(({ path }) => path);
    for (const { path, why } of failed) output.note(look.warn(`! ${path} was not written: ${why}`));
    output.result({ written, same, different, waiting, failed }, () =>
      [
        written.length === 0 ? "Nothing was written." : `${count(written.length, "file")} written.`,
        ...(waiting.length === 0 ? [] : [`Not written: ${waiting.join(", ")}`]),
        ...(written.some((path) => path.startsWith("hooks/"))
          ? [`The hooks wait for your yes: ${BRAND.command} hooks`]
          : []),
        ...(written.some((path) => path.startsWith("memory/"))
          ? [`Facts among the notes wait for your yes: ${BRAND.command} memory`]
          : []),
        ...(written.includes("config/models.json")
          ? [`Keys never come along: ${BRAND.command} key status`]
          : []),
      ].join("\n"),
    );
    return failed.length > 0 ? EXIT.unavailable : EXIT.success;
  },
};

const these = (files: number): string => (files === 1 ? "this file" : `these ${files} files`);

/** The whole text, because a yes to a name would be a yes to anything. Signs that hide or move something are shown as what they are. */
const shown = ({ path, text }: Packed): string[] => [
  `  ${path}`,
  ...visible(text)
    .trimEnd()
    .split("\n")
    .map((line) => `    | ${line}`),
];

async function textOfFile(place: string, typed: string): Promise<string> {
  try {
    const seen = await stat(place);
    if (!seen.isFile()) throw new UsageError(`${typed} is no file`);
    if (seen.size > MOST_FILE_BYTES)
      throw new UsageError(`${typed} is longer than ${MOST_FILE_BYTES >> 20} MiB`);
    return await readFile(place, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") throw new UsageError(`${typed} is not there`);
    throw error;
  }
}
