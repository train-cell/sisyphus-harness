/**
 * What a stranger says, in an answer of the program. Whoever reads the answer can be a model, so words that give a model orders are named by their
 * place and never repeated: not in what a plugin says of itself, not in the reason of a hub, and not in the name of a file. Only a person at a
 * terminal reads the text of a skill as it is, above the question (`texts.ts`).
 */
import { givesOrders } from "@harness/organ-sdk/hub";
import type { Language } from "../history/language.ts";

const INSTEAD: Readonly<Record<Language, string>> = {
  en: "(not repeated here, because it gives a model orders)",
  el: "(δεν επαναλαμβάνεται εδώ, γιατί δίνει εντολές σε ένα μοντέλο)",
};

export const repeatIn =
  (language: Language) =>
  (text: string): string =>
    givesOrders(text) ? INSTEAD[language] : text;

/**
 * The same for `--json`: every text of the answer. It keeps its form, so a program finds each member where it was. The `id` stays as it is, because
 * whoever adds or refuses it has to name it. It has no spaces, and one that gives orders has a concern of its own.
 */
export function withoutOrders<T>(answer: T): T {
  const known = new Map<string, string>();
  const said = (text: string): string => {
    const told = known.get(text) ?? (givesOrders(text) ? "•••" : text);
    known.set(text, told);
    return told;
  };
  return JSON.parse(JSON.stringify(answer), (member, value: unknown) =>
    typeof value === "string" && member !== "id" ? said(value) : value,
  ) as T;
}
