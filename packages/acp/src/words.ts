/** What a person reads in their editor, in Greek and in English (decision D40). The words of the protocol itself are for programs. */
export type Language = "en" | "el";

/** What a conversation may do, by the words of `--mode`. */
export type ModeName = "plan" | "ask" | "accept-edits" | "worktree";

interface ModeWords {
  readonly name: string;
  readonly about: string;
}

export interface Words {
  readonly done: string;
  readonly notDone: string;
  /** The only answer that an editor can give. */
  readonly no: string;
  /** Under a question that waits. `command` is what the person types in a terminal. */
  readonly allowAt: (command: string) => string;
  readonly saidNo: string;
  readonly isOver: string;
  /** A call whose end nobody has seen. */
  readonly unknownEnd: string;
  /** The words above were of an answer that broke off, and the next ones say everything again. */
  readonly onceMore: string;
  /** MCP servers of the settings of the editor. */
  readonly leftOut: (names: string) => string;
  readonly modes: Readonly<Record<ModeName, ModeWords>>;
  /** For the log of the editor. A line without an end could be anything, so nothing after it can be read. */
  readonly tooLarge: string;
}

export const WORDS: Readonly<Record<Language, Words>> = {
  en: {
    done: "The work is done",
    notDone: "The work did not reach its goal",
    no: "No, do not do this",
    allowAt: (command) =>
      `Nothing here proves that a person answers, so an editor can say no and never yes. To allow it, type in a terminal: ${command}`,
    saidNo: "The answer was no.",
    isOver: "This question is over.",
    unknownEnd: "Nobody knows how this ended.",
    onceMore: "The answer broke off. It begins again:",
    leftOut: (names) =>
      `These MCP servers of your editor do not start here: ${names}. Set up in the project what a run needs.`,
    modes: {
      plan: { name: "Plan", about: "Nothing is changed. You get a plan." },
      ask: {
        name: "Ask first",
        about:
          "Before each change of a file you see its lines. No is said here, and a yes in a terminal or on the page.",
      },
      "accept-edits": {
        name: "Accept edits",
        about: "Files of the project are changed without a question.",
      },
      worktree: {
        name: "A copy of its own",
        about: "Files are changed without a question, in a copy of the project on its own branch.",
      },
    },
    tooLarge:
      "the editor has sent a message of more than 16 MB, and nothing after it can be read. Start it again, and name a large file instead of putting it into the prompt",
  },
  el: {
    done: "Η δουλειά ολοκληρώθηκε",
    notDone: "Η δουλειά δεν έφτασε στον στόχο της",
    no: "Όχι, μην το κάνεις",
    allowAt: (command) =>
      `Εδώ τίποτα δεν δείχνει ότι απαντά άνθρωπος, γι' αυτό από τον επεξεργαστή μπορείς να πεις όχι και ποτέ ναι. Για να το επιτρέψεις, γράψε σε ένα τερματικό: ${command}`,
    saidNo: "Η απάντηση ήταν όχι.",
    isOver: "Αυτή η ερώτηση έκλεισε.",
    unknownEnd: "Κανείς δεν ξέρει πώς τελείωσε αυτό.",
    onceMore: "Η απάντηση κόπηκε στη μέση. Ξεκινά ξανά:",
    leftOut: (names) =>
      `Αυτοί οι MCP servers του επεξεργαστή σου δεν ξεκινούν εδώ: ${names}. Βάλε στο έργο όποιον χρειάζεται μια δουλειά.`,
    modes: {
      plan: { name: "Σχέδιο", about: "Δεν αλλάζει τίποτα. Παίρνεις ένα σχέδιο." },
      ask: {
        name: "Ρωτά πρώτα",
        about:
          "Πριν από κάθε αλλαγή αρχείου βλέπεις τις γραμμές της. Εδώ λες όχι, και ναι σε ένα τερματικό ή στη σελίδα.",
      },
      "accept-edits": {
        name: "Αλλάζει αρχεία",
        about: "Αλλάζει αρχεία του έργου χωρίς να ρωτά.",
      },
      worktree: {
        name: "Δικό του αντίγραφο",
        about: "Αλλάζει αρχεία χωρίς να ρωτά, σε αντίγραφο του έργου με δικό του branch.",
      },
    },
    tooLarge:
      "ο επεξεργαστής έστειλε μήνυμα πάνω από 16 MB και τίποτα μετά από αυτό δεν διαβάζεται. Ξεκίνα τον ξανά, και γράψε το όνομα ενός μεγάλου αρχείου αντί να το βάλεις στο μήνυμα",
  },
};
