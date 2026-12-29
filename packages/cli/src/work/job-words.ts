/** The words of `cron task` in the terminal, in English and in Greek (decision D40). The command and its test read the same table. */
import type { Language } from "../history/language.ts";

export interface TaskWords {
  readonly question: string;
  readonly unchanged: string;
  readonly schedule: string;
  readonly zone: string;
  readonly next: string;
  readonly goal: string;
  readonly project: string;
  readonly model: string;
  readonly mode: Readonly<Record<"plan" | "worktree", string>>;
  readonly does: string;
  readonly rights: string;
  readonly limits: string;
  readonly minutes: (count: number) => string;
  readonly turns: (count: number) => string;
  readonly channel: string;
  readonly noChannel: string;
  readonly leaves: string;
  readonly saved: (name: string) => string;
  readonly noGit: string;
  readonly noOffer: (name: string, names: readonly string[]) => string;
  /** `what` is an option, or GOAL. */
  readonly offerIsFixed: (what: string) => string;
  readonly otherProject: (root: string) => string;
  readonly modelIsAway: (model: string) => string;
}

const ENGLISH: TaskWords = {
  question: "Save this job?",
  unchanged: "nothing was saved",
  schedule: "Schedule",
  zone: "Zone",
  next: "Next",
  goal: "Task",
  project: "Project",
  model: "Model",
  mode: {
    plan: "reads the project and answers. It changes nothing",
    worktree: "works in a copy of its own. Its changes wait for you as a patch",
  },
  does: "It",
  rights: "Rights",
  limits: "At most",
  minutes: (count) => `${count} minutes`,
  turns: (count) => `${count} answers of the model`,
  channel: "Answer to",
  noChannel: "only its history",
  leaves: "the words of this job leave this computer, because its model is not on it",
  saved: (name) => `✓ ${name} is saved`,
  noGit:
    "a job that changes files works in a copy of the last commit, and this project has no commit. Use --mode plan, or commit first",
  noOffer: (name, names) =>
    names.length === 0
      ? `there is no offer "${name}", and none that brings its own schedule`
      : `there is no offer "${name}". There are: ${names.join(", ")}`,
  offerIsFixed: (what) =>
    `--offer brings what it does and what it may do, so ${what} goes not with it. A job of your own is made without --offer`,
  otherProject: (root) =>
    `this offer is about another project than ${root}. Name its folder with --project`,
  modelIsAway: (model) =>
    `the runs of this work kept its words from ${model}, so its job does too. Choose another model with --model`,
};

const GREEK: TaskWords = {
  question: "Να αποθηκευτεί η δουλειά;",
  unchanged: "δεν αποθηκεύτηκε τίποτα",
  schedule: "Πρόγραμμα",
  zone: "Ζώνη",
  next: "Επόμενα",
  goal: "Εργασία",
  project: "Έργο",
  model: "Μοντέλο",
  mode: {
    plan: "διαβάζει το έργο και απαντά. Δεν αλλάζει τίποτα",
    worktree: "δουλεύει σε δικό της αντίγραφο. Οι αλλαγές της σε περιμένουν ως patch",
  },
  does: "Τι κάνει",
  rights: "Δικαιώματα",
  limits: "Το πολύ",
  minutes: (count) => `${count} λεπτά`,
  turns: (count) => `${count} απαντήσεις του μοντέλου`,
  channel: "Απάντηση σε",
  noChannel: "μόνο στο ιστορικό της",
  leaves:
    "τα λόγια αυτής της δουλειάς φεύγουν από τον υπολογιστή, γιατί το μοντέλο της δεν είναι εδώ",
  saved: (name) => `✓ Η δουλειά «${name}» αποθηκεύτηκε`,
  noGit:
    "μια δουλειά που αλλάζει αρχεία δουλεύει σε αντίγραφο του τελευταίου commit, και αυτό το έργο δεν έχει commit. Βάλε --mode plan, ή κάνε πρώτα commit",
  noOffer: (name, names) =>
    names.length === 0
      ? `δεν υπάρχει πρόταση «${name}», ούτε άλλη με δικό της πρόγραμμα`
      : `δεν υπάρχει πρόταση «${name}». Υπάρχουν: ${names.join(", ")}`,
  offerIsFixed: (what) =>
    `Η πρόταση ορίζει ήδη τι κάνει και τι επιτρέπεται, οπότε το ${what} δεν πάει μαζί με το --offer. Δική σου δουλειά φτιάχνεις χωρίς --offer`,
  otherProject: (root) =>
    `αυτή η πρόταση αφορά άλλο έργο, όχι το ${root}. Δώσε τον φάκελό του με --project`,
  modelIsAway: (model) =>
    `όσες φορές έγινε αυτή η δουλειά, τα λόγια της δεν πήγαιναν στο ${model}. Διάλεξε άλλο μοντέλο με --model`,
};

export const taskWordsOf = (language: Language): TaskWords => (language === "el" ? GREEK : ENGLISH);
