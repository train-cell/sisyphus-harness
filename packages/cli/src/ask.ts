/** Asks the person at the terminal one short question. The question goes to stderr, so a result on stdout stays clean. */
import { createInterface } from "node:readline/promises";
import type { Io } from "./io.ts";

/** What was typed, or null when the person closed the input or pressed Ctrl-C. */
export async function askLine(io: Io, question: string): Promise<string | null> {
  const reader = createInterface({ input: io.stdin, output: io.stderr, terminal: true });
  const left = new AbortController();
  // Without this a closed input would never answer.
  const close = () => left.abort();
  reader.once("close", close);
  reader.once("SIGINT", close);
  const signal = AbortSignal.any([io.interrupted, left.signal]);
  try {
    return await reader.question(question, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
    io.stderr.write("\n");
    return null;
  } finally {
    reader.off("close", close);
    reader.close();
  }
}

/** Only a clear word is a yes. "ν" and "ναι" are for a Greek keyboard. */
export async function askYes(io: Io, question: string): Promise<boolean> {
  const typed = await askLine(io, `${question} [y/N] `);
  return /^(?:y|yes|ν|ναι)$/i.test(typed?.trim() ?? "");
}
