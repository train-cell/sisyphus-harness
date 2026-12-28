/**
 * `run --answer FILE`: the last answer of the model goes into a file when the run has ended. A file that is there is not written over
 * without `--force`, and the run checks that before it begins (`run.ts`); here the write itself is exclusive again, so a file that appears
 * meanwhile is not lost either.
 */
import { writeFile } from "node:fs/promises";
import { visible } from "@harness/tools";
import type { Invocation } from "../command.ts";
import type { AnswerFile } from "./begin.ts";

export async function writeAnswer(
  { path, force }: AnswerFile,
  answer: string,
  { output, look }: Pick<Invocation, "output" | "look">,
): Promise<void> {
  // The text of a model is shown without the signs that nobody sees; the lines stay as they are.
  const text = visible(answer);
  if (text.trim() === "") {
    output.note(look.warn(`! the run gave no answer, so ${path} is not written`));
    return;
  }
  try {
    await writeFile(path, `${text}\n`, { flag: force ? "w" : "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    output.note(
      look.warn(`! ${path} is there now, so the answer is not written: --force writes over it`),
    );
    return;
  }
  output.note(look.quiet(`· the answer is in ${path}`));
}
