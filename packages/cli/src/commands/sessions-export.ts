/** `sessions export`: a conversation as Markdown for a person, to standard output or into a new file. Nothing leaves this computer. */
import { closeSync, lstatSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { byForm } from "@harness/tools";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import type { Io } from "../io.ts";
import { idIn } from "../names.ts";
import { plainLook } from "../show/look.ts";
import { sessionNamed, talkOf, talkText } from "../show/talk.ts";
import { empty } from "./history.ts";

/** A line of the file. Its reader breaks the lines. */
const WIDTH = 400;

export const sessionsExport: Command = {
  name: "sessions export",
  places: ["SESSION", "FILE?"],
  options: {},
  summary: "a conversation as a text to read: what was said, the calls and how each task ended",
  help: `SESSION is the beginning of an ID, as "sessions" shows it, its name, or "last" for the one of your last task.
Without FILE the text goes to standard output. FILE must not be there yet, and only you can read it. The text is Markdown, and with --json it is data.
Stored secrets and what has the form of a key are taken out. What the tools have answered is not in it: inspect RUN shows that.`,
  async run(invocation) {
    const { given, io, output, kernel } = invocation;
    const [typed = "", file] = given.places;
    if (!kernel.hasHome) return empty(invocation, { sessions: [] });
    const target = file === undefined ? null : freePlace(io, file);
    const system = await kernel.system();
    const talk = await talkOf(
      system,
      await sessionNamed(system, await idIn(kernel.appHome, typed)),
      byForm,
    );
    const language = languageOf(io.env);
    const text = talkText(talk, language, plainLook(WIDTH, language));
    if (target === null) {
      output.result(talk, () => text.trimEnd());
      return EXIT.success;
    }
    try {
      writeNew(target, output.form === "human" ? text : `${JSON.stringify(talk, null, 2)}\n`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw isThere(file ?? "");
      throw error;
    }
    const bytes = statSync(target).size;
    output.result({ written: target, bytes }, () => `Written: ${target} (${bytes} bytes)`);
    return EXIT.success;
  },
};

/**
 * A new file, and nothing else: an existing one is not touched (EEXIST goes to the caller). A write that fails after the file was made
 * takes that file away again, or a half-written export would pass for a finished one.
 */
export function writeNew(target: string, body: string): void {
  const fd = openSync(target, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, body);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    rmSync(target, { force: true });
    throw error;
  }
}

const isThere = (file: string) =>
  new UsageError(`${file} is there already, and nothing is written over a file. Name another one`);

/** Looked at before the work, so that nobody waits for a refusal. */
function freePlace({ cwd, env }: Io, file: string): string {
  // In the interface no shell has written the home in the place of its sign.
  const target = resolve(cwd, file.replace(/^~(?=\/)/u, env.HOME ?? "~"));
  if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) throw isThere(file);
  if (statSync(dirname(target), { throwIfNoEntry: false })?.isDirectory() !== true)
    throw new UsageError(`the folder of ${file} is not there`);
  return target;
}
