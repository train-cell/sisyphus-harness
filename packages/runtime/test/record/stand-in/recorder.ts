/**
 * Stands in for the program that would look at the screen. It looks at nothing: it says the lines of a file, and the file
 * says too how it ends.
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

export interface Script {
  readonly lines: readonly (object | string)[];
  /**
   * What it does after the last line: it ends with this code, or waits until its input is closed, or not even then, or says the
   * last line again and again.
   */
  readonly after: number | "waits" | "stays" | "repeats";
}

const { lines, after } = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as Script;
const input = createInterface({ input: process.stdin });
input.once("line", (order) => {
  for (const line of lines) {
    const text = typeof line === "string" ? line : JSON.stringify(line);
    // What it was told goes back in the place of this sign, so that the test can see it.
    process.stdout.write(`${text.replace("ORDER", Buffer.from(order).toString("hex"))}\n`);
  }
  if (typeof after === "number") process.exit(after);
  if (after === "repeats") repeat(`${JSON.stringify(lines.at(-1))}\n`.repeat(500));
});
/** As fast as somebody reads it. */
function repeat(text: string): void {
  if (process.stdout.write(text)) setImmediate(repeat, text);
  else process.stdout.once("drain", () => repeat(text));
}
if (after === "stays") {
  process.on("SIGTERM", () => undefined);
  setInterval(() => undefined, 60_000);
}
