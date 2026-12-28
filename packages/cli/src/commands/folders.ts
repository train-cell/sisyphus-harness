/** `folders` and `folders withdraw`: the folders whose things that act the person has answered, and the way to take an answer back (plan §6.1). */
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { lookAt } from "../look-at.ts";
import { type Look, table } from "../show/look.ts";
import { type FolderRecord, recordsIn, withdrawAnswer } from "../work/folders.ts";

export const folders: Command = {
  name: "folders",
  places: [],
  options: {},
  summary: "the folders whose things that act you have answered yes or no",
  help: `A folder with MCP servers or a test command of its own asks once, at a terminal, for these exact files. This lists the answers.
A change of one of those files asks again. ${BRAND.command} folders withdraw FOLDER takes the answer back.`,
  async run({ output, kernel, look }: Invocation): Promise<ExitCode> {
    const listed = await recordsIn(kernel.appHome);
    output.result({ folders: listed.map(plain) }, () => listText(listed, look));
    return EXIT.success;
  },
};

export const foldersWithdraw: Command = {
  name: "folders withdraw",
  places: ["FOLDER"],
  options: {},
  summary: "take the answer for a folder back, so that the next run asks again",
  help: "Nothing of the folder is changed. The next run in it asks again, when a person is there to answer.",
  async run({ given, io, output, kernel }: Invocation): Promise<ExitCode> {
    const root = resolve(io.cwd, given.places[0] ?? "");
    if (!(await lookAt(root))?.isDirectory()) throw new UsageError(`${root} is no folder`);
    const withdrawn = await withdrawAnswer(kernel.appHome, root);
    output.result({ root, withdrawn }, () =>
      withdrawn ? `✓ ${root} is asked again` : `${root} had no answer`,
    );
    return EXIT.success;
  },
};

const plain = ({ root, answer, decided_at, files }: FolderRecord) => ({
  root,
  answer,
  decided_at,
  files: Object.keys(files),
});

function listText(listed: readonly FolderRecord[], look: Look): string {
  if (listed.length === 0) return "No folder has an answer yet.";
  return table(
    listed.map(({ root, answer, decided_at }) => [
      root,
      answer === "yes" ? "yes, for these files" : "no",
      decided_at,
    ]),
    look.width,
  );
}
