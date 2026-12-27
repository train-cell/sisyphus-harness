/**
 * Stands for the memory program where the real one cannot be made to fail. The first argument is a file with one answer
 * for each question, in order: a value, or `"broken"`, `"silent"`, `"flood"` (200 MiB without the end of a line) or `"end"`. A file `<file>.stubborn` keeps it running after its input closes.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [file = ""] = process.argv.slice(2);
appendFileSync(`${file}.starts`, "start\n");
// A program that keeps running when its input is closed, for the test of a program that is killed when it does not end.
if (existsSync(`${file}.stubborn`)) setInterval(() => undefined, 1_000);
const asked = `${file}.asked`;

async function flood(): Promise<void> {
  const piece = "x".repeat(1 << 20);
  for (let sent = 0; sent < 200; sent += 1)
    await new Promise((done) => process.stdout.write(piece, done));
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id } = JSON.parse(line) as { id: string };
  appendFileSync(asked, `${line}\n`);
  const answers = JSON.parse(readFileSync(file, "utf8")) as unknown[];
  const count = readFileSync(asked, "utf8").trim().split("\n").length;
  const answer = answers[count - 1];
  if (answer === "end") process.exit(0);
  if (answer === "broken") process.stdout.write("{ no json\n");
  else if (answer === "flood") await flood();
  else if (answer !== "silent") {
    process.stdout.write(`${JSON.stringify({ id, ...(answer as object) })}\n`);
  }
}
