/** Reads one line from the terminal without showing it. */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { Io } from "./io.ts";

/** The line, or null when the person has left. */
export function readHidden(io: Io, question: string): Promise<string | null> {
  // The reader writes what is typed into this stream, and it goes nowhere.
  const nowhere = new Writable({ write: (_piece, _encoding, done) => done() });
  const reader = createInterface({
    input: io.stdin,
    output: nowhere,
    terminal: true,
    historySize: 0,
  });
  return new Promise((resolve) => {
    let typed: string | null = null;
    const leave = () => reader.close();
    io.interrupted.addEventListener("abort", leave, { once: true });
    reader.once("SIGINT", () => {
      leave();
      io.interrupt?.();
    });
    reader.once("line", (line) => {
      typed = line;
      reader.close();
    });
    reader.once("close", () => {
      io.interrupted.removeEventListener("abort", leave);
      io.stderr.write("\n");
      resolve(typed);
    });
    io.stderr.write(question);
  });
}
