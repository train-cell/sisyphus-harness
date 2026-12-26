/** Saves one persona after the other in the home that it is given, each one number higher, until somebody kills it. It says each number that is saved. */
import { siteOf } from "../../src/web/site.ts";

const site = siteOf(process.argv[2] ?? "");
let { text, revision } = await site.soul();
for (let number = Number(text) + 1; ; number += 1) {
  const change = await site.writeSoul(revision, String(number));
  if (change.kind !== "written") throw new Error("somebody else has saved");
  revision = change.revision;
  process.stdout.write(`${number}\n`);
}
