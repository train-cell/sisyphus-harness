/**
 * What the program of a pack does with some inputs: `node ask.mjs ENTRY`, with the inputs as a JSON list on the standard input. For each it
 * says one of `answers`, `refuses` (with the code) and `breaks` (with the kind of the error). The packs of G1 are written by a played model
 * of ours, so this runs them as they are. The kit, which judges a pack, runs it in the sandbox.
 */
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";

const { run } = await import(pathToFileURL(process.argv[2]).href);
const said = [];
for (const input of JSON.parse(await text(process.stdin))) {
  try {
    said.push({ answers: await run(input) });
  } catch (error) {
    said.push(typeof error?.code === "string" ? { refuses: error.code } : { breaks: error.name });
  }
}
process.stdout.write(`${JSON.stringify(said)}\n`);
