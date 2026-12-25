/** One question to the person about what stands above it. `--yes` answers it, and where nobody sits nothing happens without that. */
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded } from "../errors.ts";
import { hasPerson } from "../io.ts";
import type { Words } from "./words.ts";

export const YES = { yes: { type: "boolean", short: "y" } } as const;

export async function mustAgree(
  { given, io, output }: Invocation,
  shown: string,
  question: string,
  words: Words,
): Promise<void> {
  output.note(shown);
  if (given.options.yes === true) return;
  if (!hasPerson(io)) throw new PersonNeeded(words.addYes);
  if (!(await askYes(io, question, words.unchanged))) throw new PersonNeeded(words.unchanged);
}
