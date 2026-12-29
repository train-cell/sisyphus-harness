/**
 * What the harness has written about a check, in the language of the page. The record has only its English sentence, so the page knows the
 * sentences. One that it does not know stays as it is, and so does everything that a program has said.
 */
import type { Format } from "../ui/format.ts";
import type { Words } from "../words/index.ts";

const HOW_IT_ENDED =
  /^(?:exit (-?\d+)|(signal|deadline|output limit|stopped)) after (\d+\.\d) s(?=$|:)/;

/** The tests of the folder did not run, because nobody has said yes to them. The rest of the sentence is the reason and a command. */
const FOLDER =
  /^It did not run: nobody has said yes to what this folder starts, or it has changed since(?: \((.*?)\))?\. (`[^`]+`) asks you once for this folder$/su;
const FOLDER_NO = "It did not run: you have said no to what this folder starts";

export const waitsForFolder = (detail: string): boolean => FOLDER.test(detail);

export function sayingOf(text: string, { checks: words }: Words, format: Format): string {
  const [all = "", code, end = "", seconds] = HOW_IT_ENDED.exec(text) ?? [];
  const [, , command] = FOLDER.exec(text) ?? [];
  if (command !== undefined) return words.folder(command);
  if (text === FOLDER_NO) return words.folderNo;
  if (all === "") return words.sayings[text] ?? text;
  const how = code === undefined ? (words.ends[end] ?? end) : words.exit(code);
  return `${how}, ${words.after(format.duration(Number(seconds) * 1_000))}${text.slice(all.length)}`;
}
