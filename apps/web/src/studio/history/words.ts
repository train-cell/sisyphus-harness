import { wordsOf } from "../../words/index.ts";

export const useHistoryWords = wordsOf(
  {
    title: "History",
    about:
      "The runs of this computer, the newest first. Find one by its project, its branch, how it ended, its days, or words that were said in it.",
    find: "Find a run",
    project: "Project",
    projectHint: "The ID of the project, as the page names it. Empty means every project.",
    branch: "Branch",
    branchHint: "The git branch the conversation worked on.",
    ends: "How it ended",
    endsAny: "Any way",
    from: "From",
    to: "To",
    dayHint: "A day of this computer's clock, for example 2026-12-23.",
    dayWrong: "Write the day as 2026-12-23, for example.",
    words: "Words",
    wordsHint: "Words that were said in a conversation. Greek without accents finds them too.",
    apply: "Show these runs",
    clear: "Clear the filters",
    list: "Runs found",
    listOfWords: "Places where the words were found",
    none: "No run matches these filters",
    noneAbout: "Change a filter, or clear them all and look at every run.",
    noWords: "No conversation has these words in the project you chose.",
    day: (day: string) => `The day of ${day}`,
    more: "Show more",
    turn: (turn: number) => `turn ${turn}`,
    passed: (count: number) => (count === 1 ? "1 hit" : `${count} hits`),
    sessionFor: "A conversation",
    recording: "Recording",
  },
  {
    title: "Ιστορικό",
    about:
      "Οι εκτελέσεις αυτού του υπολογιστή, η πιο πρόσφατη πρώτη. Βρες μία με το έργο της, τον κλάδο της, πώς τελείωσε, τις μέρες της ή λέξεις που ειπώθηκαν σε αυτήν.",
    find: "Βρες μια εκτέλεση",
    project: "Έργο",
    projectHint: "Το αναγνωριστικό του έργου, όπως το λέει η σελίδα. Κενό σημαίνει όλα τα έργα.",
    branch: "Κλάδος",
    branchHint: "Ο κλάδος του git πάνω στον οποίο δούλεψε η συνομιλία.",
    ends: "Πώς τελείωσε",
    endsAny: "Με όποιον τρόπο",
    from: "Από",
    to: "Έως",
    dayHint: "Μια μέρα του ρολογιού αυτού του υπολογιστή, για παράδειγμα 2026-12-23.",
    dayWrong: "Γράψε τη μέρα ως 2026-12-23, για παράδειγμα.",
    words: "Λέξεις",
    wordsHint:
      "Λέξεις που ειπώθηκαν σε μια συνομιλία. Τα ελληνικά χωρίς τόνους τις βρίσκουν επίσης.",
    apply: "Δείξε αυτές τις εκτελέσεις",
    clear: "Καθάρισε τα φίλτρα",
    list: "Εκτελέσεις που βρέθηκαν",
    listOfWords: "Σημεία όπου βρέθηκαν οι λέξεις",
    none: "Καμία εκτέλεση δεν ταιριάζει σε αυτά τα φίλτρα",
    noneAbout: "Άλλαξε ένα φίλτρο, ή καθάρισέ τα όλα και δες κάθε εκτέλεση.",
    noWords: "Καμία συνομιλία δεν έχει αυτές τις λέξεις στο έργο που διάλεξες.",
    day: (day: string) => `Η μέρα ${day}`,
    more: "Δείξε περισσότερες",
    turn: (turn: number) => `σειρά ${turn}`,
    passed: (count: number) => (count === 1 ? "1 εύρημα" : `${count} εύρημα`),
    sessionFor: "Μια συνομιλία",
    recording: "Εγγραφή",
  },
);

export const useWaterfallWords = wordsOf(
  {
    title: "Waterfall",
    bars: "Bars in time",
    about:
      "The spans of one run, in time. Each bar is one step, and the steps below another belong to the step above them. The table beside it has the same numbers.",
    figure:
      "Bars of the spans in time. Keys: plus and minus zoom, left and right arrows move, zero shows all.",
    column: {
      name: "Span",
      start: "Starts after, ms",
      length: "Length, ms",
      status: "Status",
      parent: "Belongs to",
    },
    gap: "The step above it was not kept",
    noGap: "Top step",
    running: "The run still goes on. These are the spans so far.",
    none: "Not measured",
    noneAbout: "No span of this run was kept, so nothing can be shown in time.",
    gaps: (count: number) =>
      count === 1
        ? "1 step has no step above it that was kept"
        : `${count} steps have no step above them that was kept`,
    attributes: "Details",
    total: (ms: string) => `The run took ${ms} ms in all`,
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    showAll: "Show all",
    left: "Move left",
    right: "Move right",
    again: "Try again",
  },
  {
    title: "Καταρράκτης",
    bars: "Μπάρες με τον χρόνο",
    about:
      "Τα βήματα μιας εκτέλεσης, με τον χρόνο. Κάθε μπάρα είναι ένα βήμα, και τα βήματα από κάτω ανήκουν σε αυτό που βρίσκεται από πάνω τους. Ο πίνακας δίπλα έχει τους ίδιους αριθμούς.",
    figure:
      "Μπάρες των βημάτων με τον χρόνο. Πλήκτρα: το συν και το πλην μεγεθύνουν, τα βέλη αριστερά και δεξιά μετακινούν, το μηδέν δείχνει όλα.",
    column: {
      name: "Βήμα",
      start: "Αρχίζει μετά, ms",
      length: "Διάρκεια, ms",
      status: "Κατάσταση",
      parent: "Ανήκει σε",
    },
    gap: "Το βήμα από πάνω του δεν κρατήθηκε",
    noGap: "Πρώτο βήμα",
    running: "Η εκτέλεση συνεχίζεται. Αυτά είναι τα βήματα μέχρι τώρα.",
    none: "Δεν μετρήθηκε",
    noneAbout:
      "Κανένα βήμα αυτής της εκτέλεσης δεν κρατήθηκε, οπότε δεν υπάρχει τι να δείξει ο χρόνος.",
    gaps: (count: number) =>
      count === 1
        ? "1 βήμα δεν έχει βήμα από πάνω του που να κρατήθηκε"
        : `${count} βήματα δεν έχουν βήμα από πάνω τους που να κρατήθηκε`,
    attributes: "Λεπτομέρειες",
    total: (ms: string) => `Η εκτέλεση πήρε ${ms} ms συνολικά`,
    zoomIn: "Μεγέθυνση",
    zoomOut: "Σμίκρυνση",
    showAll: "Δείξε όλα",
    left: "Μετακίνηση αριστερά",
    right: "Μετακίνηση δεξιά",
    again: "Δοκίμασε ξανά",
  },
);
