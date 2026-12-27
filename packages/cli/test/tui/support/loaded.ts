/** Loaded before the program (`node --import`): it says at the end on standard error which files the program has loaded. */
import { writeSync } from "node:fs";
import { registerHooks } from "node:module";

const seen: string[] = [];
registerHooks({
  load(url, context, next) {
    // Only what a test asks for: a pipe takes no more than some thousand letters at the end of a program.
    if (/\/packages\/cli\/src\/|pi-tui|agentclientprotocol|playwright-core/.test(url))
      seen.push(url);
    return next(url, context);
  },
});
process.on("exit", () => writeSync(2, `\nLOADED ${JSON.stringify(seen)}\n`));
