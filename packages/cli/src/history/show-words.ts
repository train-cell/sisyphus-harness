/** What `learn show` says to a person, in both languages (decision D40). */
import { BRAND } from "@harness/protocol/brand";

const run = BRAND.command;

export interface ShowWords {
  readonly needsTitle: string;
  readonly off: string;
  readonly closed: string;
  readonly begins: string;
  readonly never: string;
  readonly cut: string;
  readonly kept: (id: string) => string;
  readonly empty: string;
  readonly nobody: string;
  readonly mixed: string;
  readonly title: string;
  readonly noTitle: string;
  readonly steps: string;
  readonly byPerson: string;
  readonly inputs: string;
  readonly result: string;
  readonly check: string;
  readonly questions: string;
  readonly ofStep: (number: number) => string;
  readonly missing: string;
  readonly gaps: Readonly<Record<"purpose" | "steps" | "result" | "like", string>>;
  readonly private: (step: number | null, kinds: string) => string;
  readonly faulty: string;
  readonly like: (skills: string) => string;
  readonly notLooked: string;
  readonly ask: string;
  readonly askCheck: string;
  readonly notUnderstood: string;
  readonly seeHelp: string;
  readonly notYet: string;
  readonly help: readonly (readonly [string, string])[];
  readonly text: string;
  readonly askStore: string;
  readonly forgotten: string;
  readonly stored: (title: string) => string;
  readonly known: (title: string) => string;
  readonly waits: string;
  readonly own: string;
  readonly notRemoved: (code: string) => string;
}

export const SHOW_EN: ShowWords = {
  needsTitle: `say what you are going to show, for example: ${run} learn show "Export the weekly report"`,
  off: `the screen is never recorded unless you switch that on: ${run} flags set record.screen on`,
  closed: `the kernel takes no new part now, so nothing could be kept. Open it with: ${run} learn on`,
  begins:
    "Show it once now, as you always do it. A red sign stands on the screen for as long as it records, and the Escape key ends it.",
  never:
    "Passwords, codes, payments, banks, private windows and what you type are never kept. Only what goes into a field that you have named with --input is.",
  cut: "The recording was cut off. What came before that is here, and the end is a question.",
  kept: (id) =>
    `The events are kept for 24 hours at most. To go on: ${run} learn show --go-on ${id}`,
  empty: "Nothing was shown that could be learned, so nothing was kept.",
  nobody: `only you can say what is kept, at a terminal of its own, where you see each step: ${run} learn show. Nothing was kept here`,
  mixed: "The numbers of what becomes the skill, for example 1 or 1,2. The rest is forgotten:",
  title: "What it is for",
  noTitle: "(nobody has said it)",
  steps: "Steps",
  byPerson: "only you do this",
  inputs: "Another one each time",
  result: "At the end",
  check: "To be sure",
  questions: "Questions. An open one goes along into the skill",
  ofStep: (number) => `step ${number}`,
  missing: "Still missing",
  gaps: {
    purpose: "what it is for: title TEXT",
    steps: "a step that an assistant can do: +0 TEXT",
    result: "how the end is seen: end TEXT",
    like: "whether it is something new: new, or: update SKILL",
  },
  private: (step, kinds) =>
    `There is something private in ${step === null ? "it" : `step ${step}`} (${kinds}). Say it in other words.`,
  faulty: "This cannot be kept yet:",
  like: (skills) => `You have something like this already: ${skills}`,
  notLooked: "Nobody could look whether you have something like this already.",
  ask: "A change, y to keep it, n to forget it, ? for help:",
  askCheck: "How does one make sure of that?",
  notUnderstood: "I do not understand that.",
  seeHelp: "? shows what you can write.",
  notYet: "It cannot be kept yet. What is missing stands above.",
  help: [
    ["3 TEXT", "step 3 in other words"],
    ["-3", "take step 3 out"],
    ["3 > 1", "step 3 goes to place 1"],
    ["+3 TEXT", "a new step after step 3 (+0: the first)"],
    ["3 = {name}", "what is typed in step 3 is another one each time"],
    ['3 = "text"', "what is typed in step 3 is always this"],
    ["text = {name}", "this text is another one each time, wherever it stands"],
    ["title TEXT", "what it is for"],
    ["end TEXT", "how one sees that it is done"],
    ["ok 2", "question 2 is right as it stands"],
    ["new", "a new skill, although there is something like it"],
    ["update SKILL", "a new version of a skill that you have shown before"],
  ],
  text: "This is what would be kept, letter by letter:",
  askStore: "Keep exactly this?",
  forgotten: "Forgotten. Nothing of the recording is left.",
  stored: (title) => `kept on probation: ${title}`,
  known: (title) => `it was there already, letter by letter: ${title}`,
  waits:
    "It is in no use, and no assistant reads it. Nothing compares a workflow that was shown with and without its skill yet, so it stays there until something does. Its text:",
  own: "You have read every line of it. To use it now, take it as a skill of your own, in the folder of the project that needs it:",
  notRemoved: (code) => `an old recording could not be removed (${code})`,
};

export const SHOW_EL: ShowWords = {
  needsTitle: `πες τι θα δείξεις, για παράδειγμα: ${run} learn show "Στείλε τιμολόγιο"`,
  off: `η οθόνη δεν καταγράφεται ποτέ, αν δεν το ανοίξεις εσύ: ${run} flags set record.screen on`,
  closed: `ο πυρήνας δεν δέχεται τώρα τίποτα καινούργιο, οπότε δεν θα κρατιόταν τίποτα. Άνοιξέ το με: ${run} learn on`,
  begins:
    "Δείξ' το τώρα μία φορά, όπως το κάνεις πάντα. Όσο καταγράφεται, στην οθόνη υπάρχει ένα κόκκινο σήμα, και το πλήκτρο Escape το σταματά.",
  never:
    "Κωδικοί, πληρωμές, τράπεζες, ιδιωτικά παράθυρα και όσα πληκτρολογείς δεν κρατιούνται ποτέ. Κρατιέται μόνο ό,τι μπαίνει σε πεδίο που ονόμασες με --input.",
  cut: "Η καταγραφή κόπηκε. Όσα έγιναν πριν είναι εδώ, και το τέλος είναι ερώτηση.",
  kept: (id) =>
    `Τα γεγονότα κρατιούνται το πολύ 24 ώρες. Για να συνεχίσεις: ${run} learn show --go-on ${id}`,
  empty: "Δεν δείχτηκε κάτι που να μαθαίνεται, οπότε δεν κρατήθηκε τίποτα.",
  nobody: `μόνο εσύ λες τι κρατιέται, σε δικό του τερματικό, όπου βλέπεις κάθε βήμα: ${run} learn show. Εδώ δεν κρατήθηκε τίποτα`,
  mixed: "Οι αριθμοί όσων θα γίνουν η δεξιότητα, για παράδειγμα 1 ή 1,2. Τα άλλα ξεχνιούνται:",
  title: "Τι κάνει",
  noTitle: "(δεν το είπε κανείς)",
  steps: "Βήματα",
  byPerson: "αυτό το κάνεις μόνο εσύ",
  inputs: "Κάθε φορά άλλο",
  result: "Στο τέλος",
  check: "Για σιγουριά",
  questions: "Ερωτήσεις. Όποια μείνει ανοιχτή πάει μαζί στη δεξιότητα",
  ofStep: (number) => `βήμα ${number}`,
  missing: "Λείπει ακόμη",
  gaps: {
    purpose: "τι κάνει: τίτλος ΚΕΙΜΕΝΟ",
    steps: "ένα βήμα που μπορεί να κάνει ένας βοηθός: +0 ΚΕΙΜΕΝΟ",
    result: "πώς φαίνεται το τέλος: τέλος ΚΕΙΜΕΝΟ",
    like: "αν είναι κάτι καινούργιο: νέα, ή: ανανέωση ΔΕΞΙΟΤΗΤΑ",
  },
  private: (step, kinds) =>
    `Υπάρχει κάτι ιδιωτικό ${step === null ? "μέσα" : `στο βήμα ${step}`} (${kinds}). Πες το με άλλα λόγια.`,
  faulty: "Αυτό δεν μπορεί να κρατηθεί ακόμη:",
  like: (skills) => `Έχεις ήδη κάτι παρόμοιο: ${skills}`,
  notLooked: "Δεν μπόρεσε κανείς να κοιτάξει αν έχεις ήδη κάτι παρόμοιο.",
  ask: "Μια αλλαγή, ν για να κρατηθεί, ο για να ξεχαστεί, ? για βοήθεια:",
  askCheck: "Πώς σιγουρεύεται κανείς γι' αυτό;",
  notUnderstood: "Δεν το καταλαβαίνω.",
  seeHelp: "Το ? δείχνει τι μπορείς να γράψεις.",
  notYet: "Δεν μπορεί να κρατηθεί ακόμη. Τι λείπει το λέει πιο πάνω.",
  help: [
    ["3 ΚΕΙΜΕΝΟ", "το βήμα 3 με άλλα λόγια"],
    ["-3", "βγάλε το βήμα 3"],
    ["3 > 1", "το βήμα 3 πάει στη θέση 1"],
    ["+3 ΚΕΙΜΕΝΟ", "καινούργιο βήμα μετά το 3 (+0: πρώτο)"],
    ["3 = {όνομα}", "αυτό που γράφεται στο βήμα 3 είναι κάθε φορά άλλο"],
    ['3 = "κείμενο"', "αυτό που γράφεται στο βήμα 3 είναι πάντα αυτό"],
    ["κείμενο = {όνομα}", "αυτό το κείμενο είναι κάθε φορά άλλο, όπου κι αν βρίσκεται"],
    ["τίτλος ΚΕΙΜΕΝΟ", "τι κάνει"],
    ["τέλος ΚΕΙΜΕΝΟ", "πώς φαίνεται ότι έγινε"],
    ["οκ 2", "η ερώτηση 2 είναι σωστή όπως είναι"],
    ["νέα", "καινούργια δεξιότητα, παρότι υπάρχει κάτι παρόμοιο"],
    ["ανανέωση ΔΕΞΙΟΤΗΤΑ", "νέα έκδοση μιας δεξιότητας που έδειξες παλιότερα"],
  ],
  text: "Αυτό θα κρατηθεί, γράμμα προς γράμμα:",
  askStore: "Να κρατηθεί ακριβώς αυτό;",
  forgotten: "Ξεχάστηκε. Δεν έμεινε τίποτα από την καταγραφή.",
  stored: (title) => `κρατήθηκε σε δοκιμή: ${title}`,
  known: (title) => `υπήρχε ήδη, γράμμα προς γράμμα: ${title}`,
  waits:
    "Δεν χρησιμοποιείται, και δεν τη διαβάζει κανένας βοηθός. Τίποτα δεν συγκρίνει ακόμη μια δουλειά που δείχτηκε με και χωρίς τη δεξιότητά της, οπότε μένει εκεί μέχρι να γίνει αυτό. Το κείμενό της:",
  own: "Έχεις διαβάσει κάθε γραμμή της. Για να τη χρησιμοποιήσεις τώρα, πάρ' την ως δική σου δεξιότητα, στον φάκελο του project που τη χρειάζεται:",
  notRemoved: (code) => `μια παλιά καταγραφή δεν σβήστηκε (${code})`,
};
