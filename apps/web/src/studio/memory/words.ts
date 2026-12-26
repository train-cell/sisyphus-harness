import { wordsOf } from "../../words/index.ts";

/** The words of the memory pages. The Greek table has exactly the members of the English one. */
export const useMemoryWords = wordsOf(
  {
    title: "Memory",
    map: {
      title: "Map",
      about:
        "The notes of this project as points, one column for each layer. A line joins two notes that belong together. The table is the same map in words.",
      canvas: (n: number) =>
        `Map of ${n === 1 ? "1 note" : `${n} notes`}, by layer. The arrow keys move it, plus and minus zoom, and zero shows all.`,
      columns: {
        working: "Working",
        episodic: "Episodic",
        semantic: "Semantic",
        procedural: "Procedural",
      },
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      all: "Show all",
      table: "The notes as a table",
      note: "Note",
      layer: "Layer",
      links: "Links",
      waits: "Waits for your yes",
      pinned: "Pinned",
      yes: "Yes",
      no: "No",
      chosen: "The note you chose",
      chooseHint: "Choose a note in the table, or on the map, to read it here.",
      shown: (n: number) => (n === 1 ? "1 note on the map" : `${n} notes on the map`),
      leftOut: (n: number, links: number) =>
        `${n === 1 ? "1 note" : `${n} notes`} did not fit on the map${links > 0 ? `, with ${links === 1 ? "1 link" : `${links} links`}` : ""}. The pinned notes come first, then the newest.`,
      empty: "No notes on the map yet",
      emptyAbout: "When the memory has notes of this project, they are shown here.",
    },
    about:
      "What the harness keeps about this project, in notes. Search them, read where each one came from, and confirm or refuse the ones that wait for you.",
    search: {
      field: "What to look for",
      how: "How to search",
      button: "Search",
      keyword: "By words",
      hybrid: "By meaning",
      deep: "Both",
      empty: "Write what to look for first.",
      about:
        "Words find the exact word. Meaning finds a note that says the same in other words. Both does both and ranks them.",
    },
    results: "Results",
    count: (n: number) => (n === 1 ? "1 note found" : `${n} notes found`),
    none: "Nothing you may see matches this",
    noneAbout:
      "Private notes and notes that ask to stay away from the AI are never in this list, not even as a count.",
    meaningOff: "The search by meaning is not on",
    meaningNoReason: "The words were searched instead, and the program gave no reason.",
    why: "Why it ranked",
    words: "Words",
    meaning: "Meaning",
    exact: "Exact name",
    together: "Together",
    reason: "Reason",
    source: "Source",
    written: "Written",
    layer: "Kind",
    old: "Old",
    oldYes: "A newer note corrects it",
    notOld: "Not corrected",
    read: (title: string) => `Read it: ${title}`,
    layers: {
      working: "Working: for a while",
      episodic: "Episodic: what happened",
      semantic: "Semantic: facts",
      procedural: "Procedural: how to do things",
    } as Readonly<Record<string, string>>,
    noteTitle: "The note",
    writtenBy: "Written by",
    you: "you",
    program: (origin: string) => `a program (${origin})`,
    change: "Change a note",
    notUsed: "not used",
    act: {
      correct: "Correct this note",
      correctAbout:
        "The corrected text is kept as a note of its own. The old note ends when the new one is in force, and what was made from it ends too. A fact or a way of doing something waits for your yes in the inbox first.",
      correctTitle: "Title",
      correctText: "The text",
      correctSend: "Send the correction",
      correctStop: "Leave it as it is",
      correctEmpty: "Write something here.",
      corrected: "Corrected",
      inForce: "The corrected note is in force now.",
      waitsNow: "The corrected note waits for your yes in the inbox.",
      forget: "Forget this note",
      forgetTitle: "Forget this note?",
      forgetAbout:
        "The note file goes, with its entry in the index and its vector. It leaves every answer at once. Notes that were made from it may still repeat it: how many, you see after the forgetting.",
      forgetStays:
        "Copies of the database that the harness made earlier stay in its backups folder. The harness does not delete them by itself: delete them yourself when you no longer need them.",
      forgetYes: "Yes, forget this note",
      forgotten: "Forgotten. The note is no longer in any answer.",
      forgottenCopies: (n: number) =>
        n === 1
          ? "1 copy of the database still has it."
          : `${n} copies of the database still have it.`,
      forgottenMade: (n: number) =>
        n === 1 ? "1 note was made from it and may repeat it." : `${n} notes were made from it.`,
      cannotUndo: "It cannot be undone here: the file is removed.",
      rebuild: "Rebuild the index",
      rebuildTitle: "Rebuild the index?",
      rebuildAbout:
        "The index is made again from the note files. The notes do not change, and what you confirmed or refused stays decided.",
      rebuildYes: "Yes, rebuild the index",
      rebuilt: "Rebuilt.",
      rebuiltProblems: (n: number) =>
        n === 1 ? "1 file could not be taken in." : `${n} files could not be taken in.`,
      changed: "This note changed since you looked at it. Read it again before you decide.",
    },
    waitingLink: (n: number) => {
      if (n === 0) return "No note waits for your yes";
      return n === 1 ? "1 note waits for your yes" : `${n} notes wait for your yes`;
    },
    reasonOf: (reason: string) => reason,
    openInbox: "Open the inbox",
    inbox: {
      title: "Inbox",
      about:
        "Notes that wait for your yes. A note is used in answers only after you confirm it. A refused one is kept with the reason you give.",
      waiting: "Waiting for your yes",
      none: "No note waits for your yes",
      noneAbout:
        "When the harness has a note that it has seen in two sessions, or that a run wrote, it waits here.",
      confirm: (title: string) => `Confirm: ${title}`,
      confirmTitle: "Confirm this note?",
      confirmAbout: "It will be used in answers from now on, and only after this.",
      confirmYes: "Confirm this note",
      confirmed: "Confirmed",
      confirmedNamed: (title: string) => `Confirmed: ${title}`,
      refuse: (title: string) => `Refuse: ${title}`,
      refuseTitle: "Refuse this note?",
      refuseAbout: "It is kept with the reason, and no answer uses it.",
      subject: "About",
      why: "Why",
      whyEmpty: "Write why you refuse it.",
      refuseYes: "Refuse this note",
      refused: "Refused",
      refusedNamed: (title: string) => `Refused: ${title}`,
      changed:
        "This note changed since you looked at it. It is shown again as it is now: look at it and decide.",
      more: "Show more",
    },
    loading: "Searching…",
    noProject: "No project is open here. Start the page in a project to see its notes.",
  },
  {
    title: "Μνήμη",
    map: {
      title: "Χάρτης",
      about:
        "Οι σημειώσεις του έργου ως σημεία, με μία στήλη για κάθε επίπεδο. Μια γραμμή ενώνει δύο σημειώσεις που ανήκουν μαζί. Ο πίνακας είναι ο ίδιος χάρτης με λέξεις.",
      canvas: (n: number) =>
        `Χάρτης ${n === 1 ? "1 σημείωσης" : `${n} σημειώσεων`}, ανά επίπεδο. Τα βέλη τον μετακινούν, το συν και το πλην ζουμάρουν, και το μηδέν δείχνει όλα.`,
      columns: {
        working: "Προσωρινή",
        episodic: "Επεισοδιακή",
        semantic: "Σημασιολογική",
        procedural: "Διαδικαστική",
      },
      zoomIn: "Μεγέθυνση",
      zoomOut: "Σμίκρυνση",
      all: "Δείξε όλα",
      table: "Οι σημειώσεις ως πίνακας",
      note: "Σημείωση",
      layer: "Επίπεδο",
      links: "Σύνδεσμοι",
      waits: "Περιμένει το ναι σου",
      pinned: "Καρφιτσωμένη",
      yes: "Ναι",
      no: "Όχι",
      chosen: "Η σημείωση που διάλεξες",
      chooseHint: "Διάλεξε μια σημείωση από τον πίνακα ή από τον χάρτη, για να τη διαβάσεις εδώ.",
      shown: (n: number) => (n === 1 ? "1 σημείωση στον χάρτη" : `${n} σημειώσεις στον χάρτη`),
      leftOut: (n: number, links: number) =>
        `${n === 1 ? "1 σημείωση δεν χωρούσε" : `${n} σημειώσεις δεν χωρούσαν`} στον χάρτη${links > 0 ? ` με ${links === 1 ? "1 σύνδεσμο" : `${links} συνδέσμους`}` : ""}. Πρώτα μπαίνουν οι καρφιτσωμένες, και μετά οι νεότερες.`,
      empty: "Δεν υπάρχουν ακόμη σημειώσεις στον χάρτη",
      emptyAbout: "Όταν η μνήμη έχει σημειώσεις αυτού του έργου, φαίνονται εδώ.",
    },
    about:
      "Όσα κρατά το harness για αυτό το έργο, σε σημειώσεις. Ψάξε τις, δες από πού ήρθε η καθεμία, και επιβεβαίωσε ή απόρριψε όσες περιμένουν εσένα.",
    search: {
      field: "Τι ψάχνεις",
      how: "Πώς να ψάξω",
      button: "Ψάξε",
      keyword: "Με λέξεις",
      hybrid: "Με νόημα",
      deep: "Και τα δύο",
      empty: "Γράψε πρώτα τι ψάχνεις.",
      about:
        "Οι λέξεις βρίσκουν τη λέξη όπως είναι. Το νόημα βρίσκει σημείωση που λέει το ίδιο με άλλα λόγια. Τα δύο κάνουν και τα δύο και τα κατατάσσουν.",
    },
    results: "Αποτελέσματα",
    count: (n: number) => (n === 1 ? "Βρέθηκε 1 σημείωση" : `Βρέθηκαν ${n} σημειώσεις`),
    none: "Τίποτα από όσα βλέπεις δεν ταιριάζει",
    noneAbout:
      "Οι ιδιωτικές σημειώσεις και όσες ζητούν να μείνουν μακριά από το AI δεν μπαίνουν ποτέ σε αυτή τη λίστα, ούτε ως αριθμός.",
    meaningOff: "Η αναζήτηση με νόημα δεν είναι ανοιχτή",
    meaningNoReason: "Ψάχτηκαν οι λέξεις στη θέση της, και το πρόγραμμα δεν έδωσε λόγο.",
    why: "Γιατί βρέθηκε εδώ",
    words: "Λέξεις",
    meaning: "Νόημα",
    exact: "Ακριβές όνομα",
    together: "Μαζί",
    reason: "Λόγος",
    source: "Πηγή",
    written: "Γράφτηκε",
    layer: "Είδος",
    old: "Παλιά",
    oldYes: "Μια νεότερη σημείωση τη διορθώνει",
    notOld: "Δεν έχει διορθωθεί",
    read: (title: string) => `Διάβασέ τη: ${title}`,
    layers: {
      working: "Προσωρινή: για λίγο",
      episodic: "Επεισοδιακή: τι έγινε",
      semantic: "Σημασιολογική: γεγονότα",
      procedural: "Διαδικαστική: πώς γίνονται τα πράγματα",
    },
    noteTitle: "Η σημείωση",
    writtenBy: "Γράφτηκε από",
    you: "εσένα",
    program: (origin: string) => `ένα πρόγραμμα (${origin})`,
    change: "Αλλαγή σημείωσης",
    notUsed: "δεν χρησιμοποιήθηκε",
    act: {
      correct: "Διόρθωσε αυτή τη σημείωση",
      correctAbout:
        "Το διορθωμένο κείμενο μπαίνει ως σημείωση δική του. Η παλιά σημείωση τελειώνει όταν η νέα ισχύει, και ό,τι βγήκε από εκείνη τελειώνει μαζί της. Ένα γεγονός ή ένας τρόπος δουλειάς περιμένει πρώτα το ναι σου στα εισερχόμενα.",
      correctTitle: "Τίτλος",
      correctText: "Το κείμενο",
      correctSend: "Στείλε τη διόρθωση",
      correctStop: "Άσ' το όπως είναι",
      correctEmpty: "Γράψε κάτι εδώ.",
      corrected: "Διορθώθηκε",
      inForce: "Η διορθωμένη σημείωση ισχύει τώρα.",
      waitsNow: "Η διορθωμένη σημείωση περιμένει το ναι σου στα εισερχόμενα.",
      forget: "Ξέχνα αυτή τη σημείωση",
      forgetTitle: "Να ξεχαστεί αυτή η σημείωση;",
      forgetAbout:
        "Το αρχείο της σημείωσης φεύγει, μαζί με την εγγραφή της στο ευρετήριο και το διάνυσμά της. Φεύγει αμέσως από κάθε απάντηση. Σημειώσεις που βγήκαν από αυτήν μπορεί να την επαναλάβουν: θα τις δεις μετά τη λήθη.",
      forgetStays:
        "Αντίγραφα της βάσης που έφτιαξε ο βοηθός νωρίτερα μένουν στον φάκελο των αντιγράφων της. Ο βοηθός δεν τα σβήνει μόνος του: σβήσ' τα εσύ όταν δεν τα χρειάζεσαι.",
      forgetYes: "Ναι, ξέχνα αυτή τη σημείωση",
      forgotten: "Ξεχάστηκε. Η σημείωση δεν είναι πια σε καμία απάντηση.",
      forgottenCopies: (n: number) =>
        n === 1
          ? "1 αντίγραφο της βάσης την έχει ακόμη."
          : `${n} αντίγραφα της βάσης την έχουν ακόμη.`,
      forgottenMade: (n: number) =>
        n === 1
          ? "1 σημείωση βγήκε από αυτήν και μπορεί να την επαναλάβει."
          : `${n} σημειώσεις βγήκαν από αυτήν.`,
      cannotUndo: "Δεν γυρίζει πίσω από εδώ: το αρχείο φεύγει.",
      rebuild: "Ξαναχτίσε τον κατάλογο",
      rebuildTitle: "Να ξαναχτιστεί ο κατάλογος;",
      rebuildAbout:
        "Ο κατάλογος ξαναφτιάχνεται από τα αρχεία των σημειώσεων. Οι σημειώσεις δεν αλλάζουν, και ό,τι επιβεβαίωσες ή απέρριψες μένει αποφασισμένο.",
      rebuildYes: "Ναι, ξαναχτίσε τον κατάλογο",
      rebuilt: "Ξαναχτίστηκε.",
      rebuiltProblems: (n: number) =>
        n === 1 ? "1 αρχείο δεν μπόρεσε να μπει." : `${n} αρχεία δεν μπόρεσαν να μπουν.`,
      changed:
        "Αυτή η σημείωση άλλαξε από τότε που την διάβασες. Διάβασέ την ξανά πριν αποφασίσεις.",
    },
    waitingLink: (n: number) => {
      if (n === 0) return "Καμία σημείωση δεν περιμένει το ναι σου";
      return n === 1 ? "1 σημείωση περιμένει το ναι σου" : `${n} σημειώσεις περιμένουν το ναι σου`;
    },
    // The program gives its reason of a hit in English. These are the forms it gives; any other is shown as it came.
    reasonOf: (reason: string) => {
      if (reason === "it was named") return "ζητήθηκε με το όνομά της";
      if (reason === "the words as they were typed") return "οι λέξεις όπως γράφτηκαν";
      if (reason === "the words, with other accents or signs between them")
        return "οι λέξεις, με άλλους τόνους ή σημεία ανάμεσά τους";
      const forms = /^other forms of the words: (.*)$/.exec(reason);
      if (forms) return `άλλες μορφές των λέξεων: ${forms[1]}`;
      const some = /^(\d+) of the (\d+) words$/.exec(reason);
      if (some) return `${some[1]} από τις ${some[2]} λέξεις`;
      return reason;
    },
    openInbox: "Άνοιξε τα εισερχόμενα",
    inbox: {
      title: "Εισερχόμενα",
      about:
        "Σημειώσεις που περιμένουν το ναι σου. Μια σημείωση χρησιμοποιείται σε απαντήσεις μόνο αφού την επιβεβαιώσεις. Μια απορριμμένη μένει με τον λόγο που έδωσες.",
      waiting: "Περιμένουν το ναι σου",
      none: "Καμία σημείωση δεν περιμένει το ναι σου",
      noneAbout:
        "Όταν το harness έχει σημείωση που είδε σε δύο συνεδρίες, ή που έγραψε μια εκτέλεση, περιμένει εδώ.",
      confirm: (title: string) => `Επιβεβαίωση: ${title}`,
      confirmTitle: "Να επιβεβαιωθεί αυτή η σημείωση;",
      confirmAbout: "Θα χρησιμοποιείται σε απαντήσεις από εδώ και πέρα, και μόνο μετά από αυτό.",
      confirmYes: "Επιβεβαίωσε τη σημείωση",
      confirmed: "Επιβεβαιώθηκε",
      confirmedNamed: (title: string) => `Επιβεβαιώθηκε: ${title}`,
      refuse: (title: string) => `Απόρριψη: ${title}`,
      refuseTitle: "Να απορριφθεί αυτή η σημείωση;",
      refuseAbout: "Μένει με τον λόγο, και καμία απάντηση δεν τη χρησιμοποιεί.",
      subject: "Θέμα",
      why: "Γιατί",
      whyEmpty: "Γράψε γιατί την απορρίπτεις.",
      refuseYes: "Απόρριψε τη σημείωση",
      refused: "Απορρίφθηκε",
      refusedNamed: (title: string) => `Απορρίφθηκε: ${title}`,
      changed:
        "Η σημείωση άλλαξε από τότε που την κοίταξες. Φαίνεται ξανά όπως είναι τώρα: δες την και αποφάσισε.",
      more: "Δείξε κι άλλες",
    },
    loading: "Ψάχνω…",
    noProject:
      "Δεν είναι ανοιχτό έργο εδώ. Ξεκίνα τη σελίδα μέσα σε ένα έργο για να δεις τις σημειώσεις του.",
  },
);
