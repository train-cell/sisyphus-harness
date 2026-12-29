/** The words about what a folder starts, in English and in Greek (decision D40). The commands and their tests read the same table. */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

export interface FolderWords {
  readonly question: string;
  readonly folder: string;
  readonly server: (name: string) => string;
  readonly tests: string;
  /** Behind what starts: how it starts. */
  readonly asOutside: string;
  readonly asAddress: string;
  readonly asTests: string;
  readonly yes: string;
  readonly ifYes: string;
  readonly no: string;
  readonly ifNo: string;
  readonly nothingBegun: string;
  /** At the beginning of a run. */
  readonly isOff: string;
  readonly notAsked: (tests: string, root: string) => string;
  /** The question about a run that began without one, and its reason. */
  readonly mayTests: (tests: string) => string;
  readonly whyAsked: string;
  /** Why a check did not run. The model and the receipt read it too. */
  readonly saidNo: string;
  readonly how: (root: string) => string;
  readonly untilTests: string;
  readonly none: string;
  readonly nothingHere: (root: string) => string;
  readonly kept: (answer: "yes" | "no", root: string) => string;
  readonly unchanged: string;
  readonly takenBack: (root: string) => string;
  readonly hadNone: (root: string) => string;
  readonly answers: Readonly<Record<"yes" | "no", string>>;
  readonly changed: string;
  readonly needsTerminal: string;
}

const command = (words: string) => `\`${BRAND.command} ${words}\``;

const ENGLISH: FolderWords = {
  question: "Let this folder start these, as they are now?",
  folder: "folder",
  server: (name) => `server ${name}`,
  tests: "tests",
  asOutside: "a program outside of the sandbox. You are asked again at each start",
  asAddress: "a connection. You are asked again at the first one of each task",
  asTests:
    "after each task that changes files, in the sandbox and without network. You are not asked again",
  yes: "yes",
  ifYes: `for exactly these. One that changes is asked about again, and ${command("folders withdraw")} takes the yes back`,
  no: "no",
  ifNo: "tasks work without them. What the AI runs by itself still goes by your rules",
  nothingBegun: "nothing was begun",
  isOff: `the tests and the servers of this folder stay off, because you have said no to them (${command("folders")})`,
  notAsked: (tests, root) =>
    `the tests of this folder (${tests}) will not run: nobody has said yes to them. ${command(`folders allow ${root}`)} asks you, and --check "${tests}" is your word for one task`,
  mayTests: (tests) => `the tests of this folder: ${tests}`,
  whyAsked: "nobody has said yes to what this folder starts, or it has changed since",
  saidNo: "you have said no to what this folder starts",
  how: (root) => `${command(`folders allow ${root}`)} asks you once for this folder`,
  untilTests: `you have said no to the tests of this folder, so nothing could measure that they pass. Name another command in place of these words, or take the no back: ${command("folders withdraw")}`,
  none: "You have said nothing about any folder yet.",
  nothingHere: (root) => `${root} starts nothing by itself: no server and no tests`,
  kept: (answer, root) =>
    answer === "yes"
      ? `✓ ${root} may start these, as they are now`
      : `✓ ${root} starts none of these`,
  unchanged: "nothing was changed",
  takenBack: (root) => `✓ your answer for ${root} is taken back, so the next task there asks again`,
  hadNone: (root) => `you have said nothing about ${root}`,
  answers: { yes: "yes", no: "no" },
  changed: "changed since, so it is asked about again",
  needsTerminal:
    "only you can say this, at a terminal or on the page of this computer. Nobody can be asked here",
};

const GREEK: FolderWords = {
  question: "Να ξεκινά αυτός ο φάκελος τα παρακάτω, όπως είναι τώρα;",
  folder: "φάκελος",
  server: (name) => `server ${name}`,
  tests: "τεστ",
  asOutside: "πρόγραμμα έξω από το sandbox. Σε ρωτά ξανά σε κάθε εκκίνηση",
  asAddress: "σύνδεση. Σε ρωτά ξανά στην πρώτη κάθε εργασίας",
  asTests:
    "μετά από κάθε εργασία που αλλάζει αρχεία, στο sandbox και χωρίς δίκτυο. Δεν σε ρωτά ξανά",
  yes: "ναι",
  ifYes: `ακριβώς για αυτά. Όποιο αλλάξει, το ξαναρωτά, και το ${command("folders withdraw")} παίρνει το ναι πίσω`,
  no: "όχι",
  ifNo: "οι εργασίες γίνονται χωρίς αυτά. Ό,τι τρέχει το AI από μόνο του ακολουθεί τους κανόνες σου",
  nothingBegun: "δεν ξεκίνησε τίποτα",
  isOff: `τα τεστ και οι servers αυτού του φακέλου μένουν κλειστά, γιατί έχεις πει όχι (${command("folders")})`,
  notAsked: (tests, root) =>
    `τα τεστ αυτού του φακέλου (${tests}) δεν θα τρέξουν: κανείς δεν έχει πει ναι. Το ${command(`folders allow ${root}`)} σε ρωτά, και το --check "${tests}" είναι ο λόγος σου για μία εργασία`,
  mayTests: (tests) => `τα τεστ αυτού του φακέλου: ${tests}`,
  whyAsked: "κανείς δεν έχει πει ναι σε όσα ξεκινά αυτός ο φάκελος, ή άλλαξαν από τότε",
  saidNo: "έχεις πει όχι σε όσα ξεκινά αυτός ο φάκελος",
  how: (root) => `Το ${command(`folders allow ${root}`)} σε ρωτά μία φορά για αυτόν τον φάκελο`,
  untilTests: `έχεις πει όχι στα τεστ αυτού του φακέλου, άρα τίποτα δεν μπορεί να μετρήσει ότι περνάνε. Γράψε άλλη εντολή στη θέση αυτών των λέξεων, ή πάρε το όχι πίσω: ${command("folders withdraw")}`,
  none: "Δεν έχεις πει ακόμα τίποτα για κανέναν φάκελο.",
  nothingHere: (root) => `Το ${root} δεν ξεκινά τίποτα από μόνο του: ούτε server ούτε τεστ`,
  kept: (answer, root) =>
    answer === "yes"
      ? `✓ Το ${root} μπορεί να ξεκινά αυτά, όπως είναι τώρα`
      : `✓ Το ${root} δεν ξεκινά κανένα από αυτά`,
  unchanged: "δεν άλλαξε τίποτα",
  takenBack: (root) =>
    `✓ η απάντησή σου για το ${root} αναιρέθηκε, και η επόμενη εργασία εκεί σε ξαναρωτά`,
  hadNone: (root) => `δεν έχεις πει τίποτα για το ${root}`,
  answers: { yes: "ναι", no: "όχι" },
  changed: "άλλαξε από τότε, άρα σε ξαναρωτά",
  needsTerminal:
    "μόνο εσύ μπορείς να το πεις, σε τερματικό ή στη σελίδα αυτού του υπολογιστή. Εδώ δεν μπορεί να ρωτηθεί κανείς",
};

export const folderWordsOf = (language: Language | undefined): FolderWords =>
  language === "el" ? GREEK : ENGLISH;
