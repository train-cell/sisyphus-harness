// stands in: the docker program and the ssh program, which are not on this computer as programs that a test may start for real
// (no Docker daemon runs here, and nothing is installed or started for a test). The first argument is the absolute path of the
// behavior file; the other arguments are the ones the real program would get. The program prints them as one JSON line, then
// writes the text of its behavior, sets its exit code, and sleeps when told to. The behavior is keyed by `run` or `rm` (docker),
// and `default` for everything else. It writes no file and reaches no network.
import { readFileSync } from "node:fs";

const [behaviorPath = "", ...args] = process.argv.slice(2);
const all = JSON.parse(readFileSync(behaviorPath, "utf8"));
const key = args[0] === "run" || args[0] === "rm" ? args[0] : "default";
const mine = all[key] ?? all.default ?? { exit: 0 };
process.stdout.write(`${JSON.stringify({ argv: args })}\n`);
if (typeof mine.stdout === "string") process.stdout.write(mine.stdout);
if (typeof mine.stderr === "string") process.stderr.write(mine.stderr);
// The exit code is set, and the program ends by itself after the text above is written.
process.exitCode = typeof mine.exit === "number" ? mine.exit : 0;
if (typeof mine.sleepMs === "number") setTimeout(() => {}, mine.sleepMs);
