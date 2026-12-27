/**
 * stands in: the pairing library of the messenger, which is not installed here and pairs a real phone only when the owner starts it. It writes
 * what a pairing process can see, its own process id, its arguments and its environment, into the report file that its last argument names.
 */
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const report = args.at(-1);
if (report === undefined) throw new Error("no report file is named");
writeFileSync(
  report,
  JSON.stringify({
    pid: process.pid,
    args: args.slice(0, -1),
    env: Object.keys(process.env).sort(),
  }),
);
