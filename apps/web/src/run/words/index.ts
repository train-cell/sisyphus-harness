import { type Language, useLayout } from "../layout.ts";
import { el } from "./el.ts";
import { en, type Words } from "./en.ts";

export type { Words };

const WORDS: Readonly<Record<Language, Words>> = { en, el };

export const useWords = (): Words => WORDS[useLayout(({ language }) => language)];
