/** `context`: what fills the window of the model in the newest request of a run. */
import type { Command } from "../command.ts";
import { Refused } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { findRun } from "../runs.ts";
import { contextNow, contextNowText } from "../show/context-now.ts";

export const context: Command = {
  name: "context",
  places: ["RUN?"],
  options: {},
  summary:
    "what fills the window of the model: rules, tools, your words, answers, and what is free",
  help: `RUN is an ID, the beginning of one, or "last", which is also meant without a word.
The numbers are tokens, as they were counted for the newest request of the run. In the interface /compact makes room before the next one.`,
  async run({ given, io, output, kernel, look }) {
    const system = await kernel.system();
    const run = await system.call("run.get", {
      run_id: await findRun(system, given.places[0] ?? "last"),
    });
    const now = await contextNow(system, run);
    if (now === null) throw new Refused("ERR_NOT_FOUND", NONE[languageOf(io.env)]);
    output.result(now, () => contextNowText(now, look));
    return EXIT.success;
  },
};

const NONE = {
  en: "this run has sent no request yet",
  el: "αυτή η εκτέλεση δεν έχει στείλει ακόμη αίτημα",
} as const;
