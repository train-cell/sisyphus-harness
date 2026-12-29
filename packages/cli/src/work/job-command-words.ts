/** The words of `cron command` in the terminal, in English and in Greek (decision D40). What a job of any kind says stands in job-words.ts. */
import type { Language } from "../history/language.ts";
import { type TaskWords, taskWordsOf } from "./job-words.ts";

export interface CommandWords extends TaskWords {
  readonly language: Language;
  readonly command: string;
  readonly needsCommand: string;
  readonly hiddenSign: string;
  readonly needsTerminal: string;
  /** The rules ask a person about this command, and at its time nobody sits there. */
  readonly asks: (minutes: number) => string;
  readonly refused: (why: string, mode: "plan" | "worktree") => string;
}

const ENGLISH: CommandWords = {
  ...taskWordsOf("en"),
  language: "en",
  command: "Command",
  mode: {
    plan: "only reads. A command that changes something is refused",
    worktree: "works in a copy of its own. Its changes wait for you as a patch",
  },
  needsCommand: "cron command needs the COMMAND after --, such as: -- git status --short",
  hiddenSign:
    "the command has a sign that a screen does not show, or a second line. Nothing was saved, because you could not see what you allow",
  needsTerminal: "only you can say yes to such a job, so it needs a terminal. Nothing was saved",
  asks: (minutes) =>
    `your rules ask before this command. Each time it waits for your yes on the phone or the page, for ${minutes} minutes at most`,
  refused: (why, mode) =>
    `the rules refuse this command, so nothing was saved: ${why}${mode === "plan" ? ". With --mode worktree it works in a copy of the project" : ""}`,
};

const GREEK: CommandWords = {
  ...taskWordsOf("el"),
  language: "el",
  command: "Εντολή",
  mode: {
    plan: "μόνο διαβάζει. Μια εντολή που αλλάζει κάτι δεν περνά",
    worktree: "δουλεύει σε δικό της αντίγραφο. Οι αλλαγές της σε περιμένουν ως patch",
  },
  needsCommand: "η cron command θέλει την εντολή μετά από --, π.χ. -- git status --short",
  hiddenSign:
    "η εντολή έχει ένα σημάδι που η οθόνη δεν δείχνει, ή δεύτερη γραμμή. Δεν αποθηκεύτηκε τίποτα, γιατί δεν θα έβλεπες τι επιτρέπεις",
  needsTerminal:
    "μόνο εσύ λες ναι σε μια τέτοια δουλειά, οπότε θέλει τερματικό. Δεν αποθηκεύτηκε τίποτα",
  asks: (minutes) =>
    `οι κανόνες σου ρωτούν πριν από αυτή την εντολή. Κάθε φορά θα περιμένει το ναι σου στο κινητό ή στη σελίδα, το πολύ ${minutes} λεπτά`,
  refused: (why, mode) =>
    `οι κανόνες δεν αφήνουν αυτή την εντολή, οπότε δεν αποθηκεύτηκε τίποτα: ${why}${mode === "plan" ? ". Με --mode worktree δουλεύει σε αντίγραφο του έργου" : ""}`,
};

export const commandWordsOf = (language: Language): CommandWords =>
  language === "el" ? GREEK : ENGLISH;
