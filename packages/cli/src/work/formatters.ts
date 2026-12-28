/**
 * `$APP_HOME/config/formatters.json`: the command of the person that puts a kind of file into its form after each edit of a model (plan §7.2), as
 * `{ ".ts": "node_modules/.bin/prettier --stdin-filepath {file}" }`. A project cannot name one. It runs as a command of the run, so the rules
 * of the person decide whether it may (`packages/tools/src/files/formatter.ts`).
 */
import type { Formatters } from "@harness/tools";
import { oneLine } from "@harness/tools";
import { UsageError } from "../errors.ts";
import { ownSettings } from "../private-file.ts";

export const FORMATTERS_FILE = "config/formatters.json";
const MOST_BYTES = 64 << 10;

/** Null: the person has named none. */
export async function formattersIn(appHome: string): Promise<Formatters | null> {
  const found = await ownSettings(appHome, FORMATTERS_FILE, MOST_BYTES);
  if (found === null) return null;
  const commands = Object.entries(found).map(([kind, command]): [string, string] => {
    const why = whyNot(kind, command);
    if (why !== null)
      throw new UsageError(`${FORMATTERS_FILE} cannot be read: ${oneLine(kind, 100)}: ${why}`);
    return [kind.toLowerCase(), String(command).trim()];
  });
  return Object.fromEntries(commands);
}

function whyNot(kind: string, command: unknown): string | null {
  if (!/^\.[^./\s]+$/u.test(kind)) return "it is no end of a name, such as .ts";
  if (typeof command !== "string" || command.trim() === "") return "beside it stands no command";
  // The file comes in at the end of the line, and in a line of several commands it would come to the last one.
  if (/[|;&<>\n]/u.test(command))
    return "one command alone reads the file on its input and prints the text. For more than one, write a script";
  if (/["']\{file\}|\{file\}["']/u.test(command)) return "{file} stands without quotes";
  if (/\s(?:--write|--in-place|-w)(?=\s|=|$)/u.test(command))
    return "this command writes into the file. It has to print the text";
  return null;
}
