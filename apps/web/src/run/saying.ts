/**
 * What the harness has written about a check, in the language of the page. The record has only its English sentence, so the page knows the
 * sentences. One that it does not know stays as it is, and so does everything that a program has said.
 */
import type { Format } from "../ui/format.ts";
import type { Words } from "../words/index.ts";

const HOW_IT_ENDED =
  /^(?:exit (-?\d+)|(signal|deadline|output limit|stopped)) after (\d+\.\d) s(?=$|:)/;

export function sayingOf(text: string, { checks: words }: Words, format: Format): string {
  const [all = "", code, end = "", seconds] = HOW_IT_ENDED.exec(text) ?? [];
  if (all === "") return words.sayings[text] ?? text;
  const how = code === undefined ? (words.ends[end] ?? end) : words.exit(code);
  return `${how}, ${words.after(format.duration(Number(seconds) * 1_000))}${text.slice(all.length)}`;
}
