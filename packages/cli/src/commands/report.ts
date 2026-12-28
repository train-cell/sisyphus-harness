/** `report`: the file for a report of a problem, shown before it is written and sent nowhere (plan §15, H12). */
import { resolve } from "node:path";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command } from "../command.ts";
import { reportFile, reportOf } from "../doctor/report.ts";
import { mustBeNew, ownFolder, previewOf, writeNew } from "../doctor/write.ts";
import { PersonNeeded } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hasPerson } from "../io.ts";

const UNCHANGED = "nothing was written";

export const report: Command = {
  name: "report",
  places: ["RUN?"],
  options: {
    to: { type: "string" },
    "no-servers": { type: "boolean" },
    yes: { type: "boolean", short: "y" },
  },
  summary: "one file about this computer and a run, for a report of a problem",
  help: `The versions, the system, what doctor says, the codes of the last errors and the shape of one run: its turns, tokens, tools and codes.
No word of yours, no answer, no command, no name of a file or a model. The file begins with a list of what is in it. You see all of it
first, and it is written after a yes. It is sent nowhere: you decide who gets it.

RUN is an ID or the beginning of one. Without it the last run.

  --to FILE      the file, instead of a new one below reports/ in the folder of the program
  --no-servers   do not ask the model servers of this computer for their list
  --yes          write it without asking`,
  async run({ given, io, output, kernel }) {
    const typed = textOf(given, "to");
    const target =
      typed === undefined ? reportFile(kernel.appHome, new Date()) : resolve(io.cwd, typed);
    if (typed === undefined) ownFolder(target);
    mustBeNew(target, typed ?? target);
    const bundle = await reportOf({
      ...{ env: io.env, kernel, signal: io.interrupted, run: given.places[0] },
      asksServers: given.options["no-servers"] !== true,
    });
    output.note(previewOf(target, bundle, "The report"));
    if (given.options.yes !== true) {
      if (!hasPerson(io))
        throw new PersonNeeded("nobody can be asked here. Read the lines above and add --yes");
      if (!(await askYes(io, `Write the report to ${target}?`, UNCHANGED)))
        throw new PersonNeeded(UNCHANGED);
    }
    const bytes = writeNew(target, typed ?? target, bundle.text);
    output.result(
      { written: target, bytes, redactions: bundle.redactions },
      () => `Written: ${target} (${bytes} bytes). It was sent nowhere`,
    );
    return EXIT.success;
  },
};
