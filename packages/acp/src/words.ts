/** What a person reads in their editor, in Greek and in English (decision D40). The words of the protocol itself are for programs. */
export type Language = "en" | "el";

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
    tooLarge:
      "the editor has sent a message of more than 1 MB, and nothing after it can be read. Start it again, and name a large file instead of putting it into the prompt",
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
    tooLarge:
      "ο επεξεργαστής έστειλε μήνυμα πάνω από 1 MB και τίποτα μετά από αυτό δεν διαβάζεται. Ξεκίνα τον ξανά, και γράψε το όνομα ενός μεγάλου αρχείου αντί να το βάλεις στο μήνυμα",
  },
};
