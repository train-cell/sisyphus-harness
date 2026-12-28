/**
 * The words about a change of the harness: its state, its checks, its reason. They are the ones of the terminal, so a change is never called
 * by two names, and a new state gets its word at one place only (`packages/cli/src/history/words.ts`).
 */
import { type Words, wordsIn } from "@harness/cli/history/words";
import { useLayout } from "../../ui/layout.ts";

export type ChangeWords = Words;

export const useChangeWords = (): ChangeWords => wordsIn(useLayout(({ language }) => language));
