/**
 * A stand-in for the program that does the work of a job. The goal of the task says what it does, so that no test writes a new
 * program (macOS looks at each new one at its first start).
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** It ends by itself after this time, because the tests that should end it may be gone. */
const LONGEST_MS = 20_000;

const work = JSON.parse(readFileSync(0, "utf8"));
const said = {
  env: () => JSON.stringify(process.env),
  work: () => JSON.stringify(work),
  folder: () => process.cwd(),
  long: () => "ω".repeat(30_000),
  picture: () => `${"ω".repeat(19_999)}🙂 and more`,
};
const [act, target = ""] = work.contract.goal.split(" ");
const answer = (text) => process.stdout.write(`progress\n${JSON.stringify({ answer: text })}\n`);

if (act in said) answer(said[act]());
else if (act === "says") process.stdout.write(`${work.contract.goal.slice(5)}\n`);
else if (act === "crash") process.exit(3);
else if (act === "noise") process.stdout.write("not json\n");
else if (act === "flood") process.stdout.write("x".repeat(3 * 1024 * 1024));
else if (act === "stubborn") {
  process.on("SIGTERM", () => undefined);
  writeFileSync(target, String(process.pid));
  setTimeout(() => undefined, LONGEST_MS);
} else if (act === "child") {
  // A program that outlives the worker and keeps its output open. When nobody ends it, it leaves a mark.
  const end = `setTimeout(() => fs.writeFileSync(process.argv[1], ""), ${LONGEST_MS})`;
  const child = spawn(process.execPath, ["-e", end, `${target}.alone`], { stdio: "inherit" });
  writeFileSync(target, String(child.pid));
  answer("the worker is done");
  process.exit(0);
}
