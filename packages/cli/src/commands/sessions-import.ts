/** `sessions import`: a conversation of another computer, out of the file that `sessions export --json` has written there. */
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { giveName, nameIn } from "../names.ts";
import { count, fit } from "../show/look.ts";
import { bringIn, firstWords, toldIn } from "../work/brought.ts";
import { chooseProject } from "../work/choose.ts";

const MOST_BYTES = 32 << 20;
/** Of the first words, when the person gives no name. */
const NAME_LETTERS = 50;

export const sessionsImport: Command = {
  name: "sessions import",
  places: ["FILE"],
  options: { name: { type: "string" }, project: { type: "string", short: "C" } },
  summary: "brings in a conversation of another computer, to go on with it here",
  help: `FILE was written there with: ${BRAND.command} sessions export SESSION FILE --json
Only the words come: what was said, the names of the calls and how each task ended. It gets an ID of its own, and nothing that was allowed
there is allowed here. The files of the project are not in it. Of a very long conversation the newest tasks come.
  --name NAME         its name in the list (its first words)
  -C, --project DIR   the project that it belongs to here (the folder you are in)`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const typed = given.places[0] ?? "";
    const told = toldIn(await textAt(resolve(io.cwd, typed), typed));
    const wanted = textOf(given, "name");
    if (wanted !== undefined) nameIn(wanted);
    const project = await chooseProject(invocation, textOf(given, "project"), "");
    const system = await kernel.system();
    const brought = await bringIn(system, project, told);
    const { session_id, tasks, left_out } = brought;
    if (wanted !== undefined) await giveName(kernel.appHome, session_id, wanted);
    else await nameByWords(kernel.appHome, session_id, await firstWords(system, told));
    output.result(brought, () =>
      [
        `Here it is ${session_id}, with ${count(tasks, "task")}. To go on with it:`,
        `  ${BRAND.command} run --session ${session_id} "…"`,
        `  ${BRAND.command} tui --session ${session_id}`,
      ].join("\n"),
    );
    if (left_out > 0)
      output.note(look.warn(`! ${count(left_out, "older task")} did not fit and is not here`));
    return EXIT.success;
  },
};

async function textAt(place: string, typed: string): Promise<string> {
  try {
    const { size } = await stat(place);
    if (size > MOST_BYTES)
      throw new UsageError(`a conversation has at most ${MOST_BYTES >> 20} MiB here`);
    return await readFile(place, "utf8");
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`${typed} cannot be read (${codeOf(error)})`);
  }
}

/** So that the person finds it in the list. Many begin with the same words. Words that are no name are no reason to leave the conversation out. */
async function nameByWords(appHome: string, id: string, words: string): Promise<void> {
  const name = fit(words.replace(/\s+/gu, " ").trim(), NAME_LETTERS);
  for (const more of ["", " (2)", " (3)", " (4)", " (5)"])
    try {
      await giveName(appHome, id, `${name}${more}`);
      return;
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
    }
}
