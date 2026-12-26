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

    /** The checks of the gate and the critic (`evidence.tsx`). */
    checks: {
      caption: "The checks of the gate",
      states: { passed: "passed", failed: "failed", open: "not decided", not_needed: "not needed" },
      notEnough: (there: string, needed: string, unit: string) =>
        `Not enough evidence yet: ${there} of about ${needed} ${unit}.`,
      units: {
        pairs: "pairs (a pair is one task, done with it and without it)",
        families: "groups of tasks",
        repetitions: "repetitions of each task",
        examples: "examples",
      },
      tasks: (points: string, side: number) =>
        side === 0
          ? "as many tasks are solved as before"
          : `of 100 tasks ${points} ${side > 0 ? "more" : "fewer"} ${points === "1" ? "is" : "are"} solved`,
      needs: (share: string, side: number) =>
        side === 0
          ? "a solved task needs as many tokens as before"
          : `a solved task needs ${share} ${side > 0 ? "more" : "fewer"} tokens`,
      seen: (said: string) => `Seen: ${said}.`,
      limit: (said: string) => `Still allowed: ${said}.`,
      works: (count: number) =>
        count === 0
          ? "none of its examples works"
          : count === 1
            ? "1 of its examples works"
            : `${count} of its examples work`,
      luck: (share: string) => `Luck alone gives such a result in ${share} of all cases.`,
      level: (value: number, needed: number | null) =>
        needed === null
          ? `The model has level ${value}.`
          : `The model has level ${value}, and level ${needed} is needed.`,
      count: (value: string) => `Counted: ${value}.`,
      countOf: (value: string, needed: string) => `Counted: ${value}. The limit is ${needed}.`,
      noCritic: "No critic was asked about this change.",
      critic: {
        passed: "The critic has found nothing against it. It wrote:",
        failed: "The critic is against it. It wrote:",
        open: "The critic has given no answer that counts. The gate says:",
      },
    },

    /** The drawing with its table (`before-after.tsx`). */
    compare: {
      before: "Without the change",
      after: "With the change",
      none: "Not measured",
      recording: (name: string) => `${name} (recording)`,
      recordingMeans:
        "A recording answered here in place of the model. Such numbers show that the test works, and nothing about the model.",
      caption: (name: string) => `Solved tasks with the change and without it: ${name}`,
      version: "Version",
      solved: "Solved",
      tried: "Tries",
      share: "Share",
      likely: "Likely between",
      between: (low: string, high: string) => `${low} and ${high}`,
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
    approve: {
      about:
        "Changes of the harness in itself that need your yes. What your yes means stands before the button. Nothing here is in use yet.",
      none: "Nothing waits for you",
      noneAbout: "A change that needs your yes stands here with all that you need to decide.",
      list: "These wait for you",
      more: (count: number) => `Only the newest ${count} stand here.`,
      rights: "What it may touch",
      rings: {
        ring_2a: "Words and settings that the harness reads.",
        ring_2b: "A part that runs as a program, for example a plugin.",
        ring_1: "The code of the harness itself.",
      } as Readonly<Record<string, string>>,
      noNewRights: "It asks for no new right.",
      rightsOpen: "Nobody has checked yet whether it asks for new rights.",
      cost: "Trying it has cost",
      three: (tokens: string, money: string, minutes: string) =>
        `Tokens: ${tokens}. Money: ${money}. Minutes: ${minutes}.`,
      ends: "Runs out",
      endsNever:
        "It has no end date. It ends by itself when another version of the same part comes into use first.",
      folder: "Folder",
      nothingMerged:
        "Your yes merges nothing. You put the change into the program yourself, from this folder of the harness:",
      tests: "The tests",
      critic: "The critic",
      lines: "What it changes, line by line",
      lessonLines: "This counts with your yes, letter by letter",
      yesVersion: "Yes to this version",
      askVersion: "Say yes to this version of the program?",
      yesLesson: "Yes, use it",
      yesTry: "Yes, try it",
      askTry: "Try this from now on?",
      thisVersion: "Your yes counts for exactly these lines. Another version needs another yes.",
      no: "No, refuse it",
      noAbout: "It ends here, and nothing of it comes into use.",
      whyNo: "Why (you may leave this empty)",
      onlyNo: "Its record is damaged, so it takes no yes. You can refuse it.",
      noLines: "Its lines cannot be read now, so nobody can say yes to them.",
      notAllLines:
        "Not all of its lines can be shown, so it takes no yes. Refuse it, and teach it in fewer words.",
      accepted: "The kernel has written down your yes.",
      refused: "Refused. Nothing of it is in use.",
      notCounted: "Your answer did not count",
      standsNow: (state: string) => `The change stands now: ${state}.`,
    },

    /** /learn/change */
    change: {
      about: "What a change does, and what the tests say with it and without it.",
      choose: "Choose a change",
      chooseAbout: "The newest one stands first, also when it was refused or is not decided.",
      none: "There is no change to look at",
      noneAbout:
        "The harness looks for improvements of itself only when you switch that on. What it finds stands here.",
      unknown: "There is no such change",
      unknownAbout: "The address names a change that the harness does not know.",
      tooOld:
        "So many changes of this part came after it that this page does not reach it any more.",
      toApprove: "Read it and answer",
      verdict: {
        accept: "The tests say yes.",
        reject: "The tests say no.",
        defer: "The tests give no answer yet.",
      },
      verdictAbout: {
        accept:
          "It is better at what it was made for, and nothing else got worse by more than the limit.",
        reject: "At least one check has failed, so it does not come into use.",
        defer:
          "That is a normal answer. What was seen can be luck, or something could not be tried. So nothing is changed.",
      },
      numbers: "With it and without it",
      numbersAbout:
        "The dot is what was seen. The line is where the true share probably lies. When the two lines overlap a lot, the difference can be luck.",
      noNumbers: "No test run of this change is written down",
      noNumbersAbout: "Without runs there is nothing to compare, so no number stands here.",
      yourTalks: "Your conversations",
      regression: "What worked before",
      firstTry: "Solved at the first try",
      tokens: "Tokens for each solved task",
      greekHits: "Greek search: the right note is among the first 5",
      countingError: "Error in counting tokens",
      fromTo: (before: string, after: string) => `${before} without it, ${after} with it`,
      checks: "The checks of the gate",
      critic: "The critic",
      lines: "The lines that change",
      steps: "Its way, step by step",
      proposed: "Proposed",
      byYou: "You said yes",
      byGate: "The gate let it in without your yes",
      shadow: "Only watched: it chose, and nothing was done with its choices",
      canary: "On trial in some of your conversations",
      promoted: "In use",
      now: (state: string) => `Now: ${state}.`,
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

    checks: {
      caption: "Οι έλεγχοι της πύλης",
      states: {
        passed: "πέρασε",
        failed: "δεν πέρασε",
        open: "χωρίς απόφαση",
        not_needed: "δεν χρειάζεται",
      },
      notEnough: (there, needed, unit) =>
        `Τα στοιχεία δεν φτάνουν ακόμη: ${there} από περίπου ${needed} ${unit}.`,
      units: {
        pairs: "ζευγάρια (ζευγάρι είναι μία εργασία που έγινε με αυτήν και χωρίς αυτήν)",
        families: "ομάδες εργασιών",
        repetitions: "επαναλήψεις κάθε εργασίας",
        examples: "παραδείγματα",
      },
      tasks: (points, side) =>
        side === 0
          ? "λύνονται όσες εργασίες λύνονταν και πριν"
          : points === "1"
            ? `στις 100 εργασίες λύνεται 1 ${side > 0 ? "περισσότερη" : "λιγότερη"}`
            : `στις 100 εργασίες λύνονται ${points} ${side > 0 ? "περισσότερες" : "λιγότερες"}`,
      needs: (share, side) =>
        side === 0
          ? "μια λυμένη εργασία θέλει όσα tokens και πριν"
          : `μια λυμένη εργασία θέλει ${share} ${side > 0 ? "περισσότερα" : "λιγότερα"} tokens`,
      seen: (said) => `Μετρήθηκε: ${said}.`,
      limit: (said) => `Επιτρέπεται ακόμη: ${said}.`,
      works: (count) =>
        count === 0
          ? "δεν δουλεύει κανένα από τα παραδείγματά της"
          : count === 1
            ? "δουλεύει 1 από τα παραδείγματά της"
            : `δουλεύουν ${count} από τα παραδείγματά της`,
      luck: (share) => `Τέτοιο αποτέλεσμα βγαίνει και από τύχη, στο ${share} των περιπτώσεων.`,
      level: (value, needed) =>
        needed === null
          ? `Το μοντέλο έχει επίπεδο ${value}.`
          : `Το μοντέλο έχει επίπεδο ${value} και χρειάζεται επίπεδο ${needed}.`,
      count: (value) => `Μετρήθηκαν: ${value}.`,
      countOf: (value, needed) => `Μετρήθηκαν: ${value}. Το όριο είναι ${needed}.`,
      noCritic: "Δεν ρωτήθηκε κριτής για αυτή την αλλαγή.",
      critic: {
        passed: "Ο κριτής δεν βρήκε κάτι εναντίον της. Έγραψε:",
        failed: "Ο κριτής είναι εναντίον της. Έγραψε:",
        open: "Ο κριτής δεν έδωσε απάντηση που να μετρά. Η πύλη λέει:",
      },
    },

    compare: {
      before: "Χωρίς την αλλαγή",
      after: "Με την αλλαγή",
      none: "Δεν μετρήθηκε",
      recording: (name) => `${name} (εγγραφή)`,
      recordingMeans:
        "Εδώ απάντησε μια εγγραφή στη θέση του μοντέλου. Τέτοιοι αριθμοί δείχνουν ότι δουλεύει η δοκιμή, και τίποτα για το μοντέλο.",
      caption: (name) => `Λυμένες εργασίες με την αλλαγή και χωρίς αυτήν: ${name}`,
      version: "Έκδοση",
      solved: "Λύθηκαν",
      tried: "Δοκιμές",
      share: "Ποσοστό",
      likely: "Πιθανότατα ανάμεσα σε",
      between: (low, high) => `${low} και ${high}`,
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

    approve: {
      about:
        "Αλλαγές του harness στον εαυτό του που χρειάζονται το ναι σου. Τι σημαίνει το ναι σου το λέει η σελίδα πριν από το κουμπί. Τίποτα εδώ δεν ισχύει ακόμη.",
      none: "Τίποτα δεν περιμένει εσένα",
      noneAbout:
        "Μια αλλαγή που χρειάζεται το ναι σου στέκει εδώ, με όλα όσα χρειάζεσαι για να αποφασίσεις.",
      list: "Αυτές περιμένουν εσένα",
      more: (count) => `Εδώ στέκουν μόνο οι ${count} πιο νέες.`,
      rights: "Τι μπορεί να αγγίξει",
      rings: {
        ring_2a: "Λόγια και ρυθμίσεις που διαβάζει το harness.",
        ring_2b: "Ένα κομμάτι που τρέχει ως πρόγραμμα, για παράδειγμα ένα πρόσθετο.",
        ring_1: "Τον κώδικα του ίδιου του harness.",
      },
      noNewRights: "Δεν ζητά κανένα νέο δικαίωμα.",
      rightsOpen: "Δεν έχει ελέγξει κανείς ακόμη αν ζητά νέα δικαιώματα.",
      cost: "Η δοκιμή της κόστισε",
      three: (tokens, money, minutes) => `Tokens: ${tokens}. Χρήματα: ${money}. Λεπτά: ${minutes}.`,
      ends: "Λήγει",
      endsNever:
        "Δεν έχει ημερομηνία λήξης. Τελειώνει μόνη της, αν μπει πρώτα σε χρήση άλλη έκδοση του ίδιου κομματιού.",
      folder: "Φάκελος",
      nothingMerged:
        "Το ναι σου δεν ενώνει τίποτα. Την αλλαγή τη βάζεις εσύ στο πρόγραμμα, από αυτόν τον φάκελο του harness:",
      tests: "Οι δοκιμές",
      critic: "Ο κριτής",
      lines: "Τι αλλάζει, γραμμή γραμμή",
      lessonLines: "Αυτό ισχύει με το ναι σου, γράμμα προς γράμμα",
      yesVersion: "Ναι σε αυτή την έκδοση",
      askVersion: "Ναι σε αυτή την έκδοση του προγράμματος;",
      yesLesson: "Ναι, να ισχύει",
      yesTry: "Ναι, δοκίμασέ την",
      askTry: "Να δοκιμαστεί από εδώ και πέρα;",
      thisVersion:
        "Το ναι σου μετρά για αυτές ακριβώς τις γραμμές. Μια άλλη έκδοση χρειάζεται άλλο ναι.",
      no: "Όχι, απόρριψέ την",
      noAbout: "Σταματά εδώ, και τίποτα από αυτήν δεν μπαίνει σε χρήση.",
      whyNo: "Γιατί (μπορείς να το αφήσεις κενό)",
      onlyNo: "Η καταγραφή της είναι χαλασμένη, οπότε δεν παίρνει ναι. Μπορείς να την απορρίψεις.",
      noLines: "Οι γραμμές της δεν διαβάζονται τώρα, οπότε κανείς δεν μπορεί να πει ναι σε αυτές.",
      notAllLines:
        "Δεν χωρούν να φανούν όλες οι γραμμές της, οπότε δεν παίρνει ναι. Απόρριψέ την και δίδαξέ το με λιγότερα λόγια.",
      accepted: "Ο πυρήνας έγραψε το ναι σου.",
      refused: "Απορρίφθηκε. Τίποτα από αυτήν δεν είναι σε χρήση.",
      notCounted: "Η απάντησή σου δεν μέτρησε",
      standsNow: (state) => `Η αλλαγή τώρα: ${state}.`,
    },

    change: {
      about: "Τι κάνει μια αλλαγή, και τι λένε οι δοκιμές με αυτήν και χωρίς αυτήν.",
      choose: "Διάλεξε μια αλλαγή",
      chooseAbout: "Πρώτη στέκει η πιο νέα, ακόμη και αν απορρίφθηκε ή δεν έχει κριθεί.",
      none: "Δεν υπάρχει αλλαγή για να δεις",
      noneAbout:
        "Το harness ψάχνει βελτιώσεις για τον εαυτό του μόνο όταν το ανοίξεις. Ό,τι βρει στέκει εδώ.",
      unknown: "Δεν υπάρχει τέτοια αλλαγή",
      unknownAbout: "Η διεύθυνση γράφει μια αλλαγή που δεν την ξέρει το harness.",
      tooOld:
        "Μετά από αυτήν ήρθαν τόσες αλλαγές στο ίδιο κομμάτι, που η σελίδα δεν τη φτάνει πια.",
      toApprove: "Διάβασέ την και απάντησε",
      verdict: {
        accept: "Οι δοκιμές λένε ναι.",
        reject: "Οι δοκιμές λένε όχι.",
        defer: "Οι δοκιμές δεν δίνουν ακόμη απάντηση.",
      },
      verdictAbout: {
        accept:
          "Είναι καλύτερη σε αυτό για το οποίο έγινε, και τίποτα άλλο δεν χειροτέρεψε πέρα από το όριο.",
        reject: "Τουλάχιστον ένας έλεγχος δεν πέρασε, οπότε δεν μπαίνει σε χρήση.",
        defer:
          "Είναι κανονική απάντηση. Ό,τι φάνηκε μπορεί να είναι τύχη, ή κάτι δεν μπόρεσε να δοκιμαστεί. Οπότε δεν αλλάζει τίποτα.",
      },
      numbers: "Με αυτήν και χωρίς αυτήν",
      numbersAbout:
        "Η τελεία είναι ό,τι μετρήθηκε. Η γραμμή δείχνει πού βρίσκεται πιθανότατα το αληθινό ποσοστό. Όταν οι δύο γραμμές πέφτουν πολύ η μία πάνω στην άλλη, η διαφορά μπορεί να είναι τύχη.",
      noNumbers: "Δεν υπάρχει γραμμένη δοκιμή για αυτή την αλλαγή",
      noNumbersAbout: "Χωρίς δοκιμές δεν υπάρχει κάτι να συγκριθεί, οπότε δεν στέκει εδώ αριθμός.",
      yourTalks: "Οι δικές σου συνομιλίες",
      regression: "Ό,τι δούλευε πριν",
      firstTry: "Λύθηκαν με την πρώτη",
      tokens: "Tokens για κάθε λυμένη εργασία",
      greekHits: "Αναζήτηση στα ελληνικά: η σωστή σημείωση είναι στις 5 πρώτες",
      countingError: "Λάθος στο μέτρημα των tokens",
      fromTo: (before, after) => `${before} χωρίς αυτήν, ${after} με αυτήν`,
      checks: "Οι έλεγχοι της πύλης",
      critic: "Ο κριτής",
      lines: "Οι γραμμές που αλλάζουν",
      steps: "Ο δρόμος της, βήμα βήμα",
      proposed: "Προτάθηκε",
      byYou: "Είπες ναι",
      byGate: "Την άφησε να μπει η πύλη, χωρίς το ναι σου",
      shadow: "Μόνο παρακολούθηση: διάλεγε, και καμία επιλογή της δεν έγινε πράξη",
      canary: "Σε δοκιμή σε μερικές από τις συνομιλίες σου",
      promoted: "Σε χρήση",
      now: (state) => `Τώρα: ${state}.`,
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
