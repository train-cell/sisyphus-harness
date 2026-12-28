/** What is said when an answer goes back to the model because of its form (`run --schema`). */
import { visible } from "@harness/tools/text";
import type { Language } from "../history/language.ts";

interface FormAsk {
  readonly round?: unknown;
  readonly most?: unknown;
  readonly problem?: unknown;
}

/** The problem can name a member that the model has made up, so its signs are looked at. */
export function formText({ round, most, problem }: FormAsk, language: Language): string {
  const why = visible(typeof problem === "string" ? problem : "").slice(0, 300);
  const which = `${Number(round)}/${Number(most)}`;
  return language === "el"
    ? `η απάντηση δεν έχει τη μορφή του --schema (${why}), οπότε ζητιέται ξανά (${which})`
    : `the answer does not have the form of --schema (${why}), so it is asked for again (${which})`;
}
