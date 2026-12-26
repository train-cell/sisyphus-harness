/**
 * The words of the pages of "Learn", a block for each page. What a change is called, its states, its checks and its reasons are not here:
 * they come from the terminal (`change-words.ts`), so nothing has two names.
 */
import { wordsOf } from "../../words/index.ts";

export const useLearnWords = wordsOf(
  {
    /** The head that the pages share (`head.tsx`). */
    ways: "Pages about learning",
    notBuilt: {
      title: "This page is not built yet",
      nowhere: "Nothing in the terminal shows this today either.",
      inTerminal: "Until then the terminal shows it:",
    },

    /** A change in one line (`change-line.tsx`). */
    line: {
      size: (files: number, added: string, removed: string) =>
        `${files === 1 ? "1 file" : `${files} files`}, lines: +${added} −${removed}`,
      noSize: "size not known",
      by: (who: string) => `written by ${who}`,
      byLesson: "from a correction of yours",
      byNobody: "no model wrote it",
      noTime: "nobody can read any more when it was made",
    },
    list: {
      more: "Show older ones",
      damaged: "The record of this one is damaged. It goes no further.",
    },

    /** The lines of files (`lines.tsx`). */
    lines: {
      none: "No file is different.",
      of: (path: string) => `Lines of ${path}`,
      what: "What happens to the line",
      text: "The line",
      signs: { "+": "comes", "-": "goes", " ": "stays", "~": "lines left out" } as Readonly<
        Record<"+" | "-" | " " | "~", string>
      >,
      missing: (count: number) =>
        count === 1 ? "1 more line is not shown here." : `${count} more lines are not shown here.`,
    },

    /** What a change costs and saves (`measures.tsx`). */
    measures: {
      caption: "What it has cost and what it saves",
      tokens: "Tokens",
      money: "Money",
      minutes: "Minutes",
      spent: "Trying it out has cost",
      promised: "Promised for 30 days",
      saved: "Saved so far",
      notMeasured: "Not measured",
      notProven: "nothing certain yet",
    },

    /** The button that takes a change back, and its window (`take-back.tsx`). */
    back: {
      take: "Take back",
      title: "Take this change back?",
      yes: "Yes, take it back",
      done: "Taken back.",
      notYet: (state: string) => `The way back has begun and is not over. State now: ${state}`,
      notInUse: "It is not in use yet, so nothing has to be put back. It ends here.",
      comesBack: "The version from before it comes back.",
      goesAway: "The part was not there before, so it goes away.",
      core: "You have merged this change into the program yourself. Take it out of the code first, with git revert. Then this button writes down that it is gone.",
      edited: "Somebody has edited these files by hand",
      editedAbout:
        "Red lines are what the harness wrote, green lines are what stands there now. Nothing is written over unless you choose it here.",
      deleted: "The files of this part were deleted by hand.",
      letThemGo: "Put my edits aside in a copy, and take the change back",
      moved: "Nothing was changed: something has moved on since you looked",
      movedAbout: "Above stands how it is now. Look at it, and choose again.",
    },

    /** /learn */
    changes: {
      about: "What the harness changed in itself, the newest first. Each change can be taken back.",
      measures: "Tokens, money and minutes stand side by side. They are never added up.",
      others: "What was refused or still waits has changed nothing, so it is not here:",
      toRefused: "Refused",
      toApprove: "To approve",
      promised: "Promised",
      nothingPromised: "No number was promised.",
      came: "What came",
      notYet: "Not measured yet",
      repaired: (count: number, all: number) =>
        all === 1
          ? count === 1
            ? "the example it was made for works now"
            : "not proven that the example it was made for works now"
          : `${count} of ${all} examples it was made for work now`,
      worse: (count: number) =>
        count === 0
          ? "nothing was seen that got worse"
          : count === 1
            ? "1 check found something worse"
            : `${count} checks found something worse`,
      cost: (share: string, side: number) =>
        side === 0
          ? "a task costs the same"
          : `a task costs ${share} ${side > 0 ? "more" : "less"}`,
      time: (share: string, side: number) =>
        side === 0
          ? "a task takes as long as before"
          : `a task takes ${share} ${side > 0 ? "longer" : "less time"}`,
      fromTrial: "Measured in the trial before it came into use.",
      fromTalks: (count: number) => `Measured in ${count} of your conversations.`,
    },

    /** /learn/approve */
    approve: {},

    /** /learn/change */
    change: {
      about: "What a change does, and what the tests say with it and without it.",
      choose: "Choose a change",
      chooseAbout: "The newest one stands first, also when it was refused or is not decided.",
      none: "There is no change to look at",
      noneAbout:
        "The harness looks for improvements of itself only when you switch that on. What it finds stands here.",
    },

    /** /learn/refused */
    refused: {},

    /** /learn/gaps */
    gaps: {},

    /** /learn/ideas */
    ideas: {},

    /** /learn/money */
    money: {},

    /** /learn/parts */
    parts: {},

    /** /learn/safety */
    safety: {},
  },
  {
    ways: "Σελίδες για τη μάθηση",
    notBuilt: {
      title: "Αυτή η σελίδα δεν έχει φτιαχτεί ακόμη",
      nowhere: "Σήμερα δεν το δείχνει ούτε το τερματικό.",
      inTerminal: "Μέχρι τότε το δείχνει το τερματικό:",
    },

    line: {
      size: (files, added, removed) =>
        `${files === 1 ? "1 αρχείο" : `${files} αρχεία`}, γραμμές: +${added} −${removed}`,
      noSize: "άγνωστο μέγεθος",
      by: (who) => `την έγραψε το ${who}`,
      byLesson: "από δική σου διόρθωση",
      byNobody: "δεν την έγραψε μοντέλο",
      noTime: "δεν διαβάζεται πια πότε έγινε",
    },
    list: {
      more: "Δείξε παλιότερες",
      damaged: "Η καταγραφή αυτής της αλλαγής είναι χαλασμένη. Δεν προχωρά.",
    },

    lines: {
      none: "Κανένα αρχείο δεν διαφέρει.",
      of: (path) => `Γραμμές του ${path}`,
      what: "Τι γίνεται με τη γραμμή",
      text: "Η γραμμή",
      signs: { "+": "μπαίνει", "-": "φεύγει", " ": "μένει", "~": "γραμμές που λείπουν" },
      missing: (count) =>
        count === 1
          ? "1 γραμμή ακόμη δεν φαίνεται εδώ."
          : `${count} γραμμές ακόμη δεν φαίνονται εδώ.`,
    },

    measures: {
      caption: "Τι κόστισε και τι γλιτώνει",
      tokens: "Tokens",
      money: "Χρήματα",
      minutes: "Λεπτά",
      spent: "Η δοκιμή της κόστισε",
      promised: "Υποσχέθηκε για 30 μέρες",
      saved: "Γλίτωσε ως τώρα",
      notMeasured: "Δεν μετρήθηκε",
      notProven: "τίποτα σίγουρο ακόμη",
    },

    back: {
      take: "Αναίρεση",
      title: "Να αναιρεθεί αυτή η αλλαγή;",
      yes: "Ναι, αναίρεσέ την",
      done: "Αναιρέθηκε.",
      notYet: (state) => `Η αναίρεση ξεκίνησε και δεν τελείωσε. Τώρα: ${state}`,
      notInUse: "Δεν είναι σε χρήση ακόμη, οπότε δεν χρειάζεται να επιστρέψει κάτι. Σταματά εδώ.",
      comesBack: "Επιστρέφει η έκδοση που ίσχυε πριν από αυτήν.",
      goesAway: "Το κομμάτι δεν υπήρχε πριν, οπότε φεύγει.",
      core: "Αυτή την αλλαγή την ένωσες εσύ με το πρόγραμμα. Βγάλε την πρώτα από τον κώδικα, με git revert. Μετά το κουμπί γράφει ότι έφυγε.",
      edited: "Κάποιος άλλαξε αυτά τα αρχεία με το χέρι",
      editedAbout:
        "Οι κόκκινες γραμμές είναι ό,τι έγραψε το harness, οι πράσινες ό,τι υπάρχει εκεί τώρα. Δεν γράφεται τίποτα από πάνω, αν δεν το διαλέξεις εδώ.",
      deleted: "Κάποιος έσβησε τα αρχεία αυτού του κομματιού με το χέρι.",
      letThemGo: "Κράτησε τις δικές μου αλλαγές σε αντίγραφο, και αναίρεσε την αλλαγή",
      moved: "Δεν άλλαξε τίποτα: κάτι προχώρησε από τότε που κοίταξες",
      movedAbout: "Πιο πάνω φαίνεται πώς είναι τώρα. Δες το, και διάλεξε ξανά.",
    },

    changes: {
      about: "Τι άλλαξε το harness στον εαυτό του, με πρώτο το πιο νέο. Κάθε αλλαγή αναιρείται.",
      measures: "Tokens, χρήματα και λεπτά στέκουν δίπλα δίπλα. Δεν προστίθενται ποτέ.",
      others: "Ό,τι απορρίφθηκε ή περιμένει ακόμη δεν άλλαξε τίποτα, οπότε δεν είναι εδώ:",
      toRefused: "Όσες απορρίφθηκαν",
      toApprove: "Για έγκριση",
      promised: "Υποσχέθηκε",
      nothingPromised: "Δεν υποσχέθηκε κάποιον αριθμό.",
      came: "Τι έφερε",
      notYet: "Δεν μετρήθηκε ακόμη",
      repaired: (count, all) =>
        all === 1
          ? count === 1
            ? "το παράδειγμα για το οποίο έγινε δουλεύει τώρα"
            : "δεν αποδείχτηκε ότι δουλεύει το παράδειγμα για το οποίο έγινε"
          : `δουλεύουν τώρα ${count} από τα ${all} παραδείγματα για τα οποία έγινε`,
      worse: (count) =>
        count === 0
          ? "δεν φάνηκε κάτι να χειροτέρεψε"
          : count === 1
            ? "1 έλεγχος βρήκε κάτι χειρότερο"
            : `${count} έλεγχοι βρήκαν κάτι χειρότερο`,
      cost: (share, side) =>
        side === 0
          ? "μια εργασία κοστίζει το ίδιο"
          : `μια εργασία κοστίζει ${share} ${side > 0 ? "περισσότερο" : "λιγότερο"}`,
      time: (share, side) =>
        side === 0
          ? "μια εργασία κρατά όσο πριν"
          : `μια εργασία κρατά ${share} ${side > 0 ? "περισσότερο" : "λιγότερο"}`,
      fromTrial: "Μετρήθηκε στη δοκιμή, πριν μπει σε χρήση.",
      fromTalks: (count) => `Μετρήθηκε σε ${count} δικές σου συνομιλίες.`,
    },

    approve: {},

    change: {
      about: "Τι κάνει μια αλλαγή, και τι λένε οι δοκιμές με αυτήν και χωρίς αυτήν.",
      choose: "Διάλεξε μια αλλαγή",
      chooseAbout: "Πρώτη στέκει η πιο νέα, ακόμη και αν απορρίφθηκε ή δεν έχει κριθεί.",
      none: "Δεν υπάρχει αλλαγή για να δεις",
      noneAbout:
        "Το harness ψάχνει βελτιώσεις για τον εαυτό του μόνο όταν το ανοίξεις. Ό,τι βρει στέκει εδώ.",
    },

    refused: {},

    gaps: {},

    ideas: {},

    money: {},

    parts: {},

    safety: {},
  },
);

export type LearnWords = ReturnType<typeof useLearnWords>;
