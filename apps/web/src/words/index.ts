/** The words of the page in the language of the person. Each area of the Studio brings its own; these are the ones that all share. */
import { type Language, useLayout } from "../ui/layout.ts";
import { el } from "./el.ts";
import { en, type Words } from "./en.ts";

export type { Words };

/** The words of one part of the page. The Greek ones must have exactly the members of the English ones, or the page does not build. */
export function wordsOf<T extends object>(en: T, el: NoInfer<T>): () => T {
  const all: Readonly<Record<Language, T>> = { en, el };
  return () => all[useLayout(({ language }) => language)];
}

export const useWords: () => Words = wordsOf(en, el);
