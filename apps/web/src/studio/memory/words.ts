import { wordsOf } from "../../words/index.ts";
import { reasonInGreek } from "./reason.ts";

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
        "By words finds exactly the word that you typed. By meaning also finds notes that say the same in other words.",
    },
    results: "Results",
    count: (n: number) => (n === 1 ? "1 note found" : `${n} notes found`),
    none: "Nothing you may see matches this",
    noneAbout:
      "Private notes and notes that ask to stay away from the AI are never in this list, not even as a count.",
    meaningOff: "The search by meaning is not on",
    meaningNoReason: "The search was made by words. The program did not say why.",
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
    unknown: "not known",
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
        "The note file goes, and everything that the search knows of it. It leaves every answer at once. Notes that were made from it may still repeat it. The page says how many when it is done.",
      forgetStays:
        "Copies of the ledger that the harness made earlier may still have it. They stay in state/backups. The harness does not delete them by itself, and the newest one is your way back when the ledger is broken.",
      forgetYes: "Yes, forget this note",
      forgotten: "Forgotten. The note is no longer in any answer.",
      forgottenCopies: (n: number) =>
        n === 1 ? "1 copy of the ledger still has it." : `${n} copies of the ledger still have it.`,
      forgottenMade: (n: number) =>
        n === 1
          ? "1 note was made from it and may repeat it."
          : `${n} notes were made from it and may repeat it.`,
      cannotUndo: "It cannot be undone here: the file is removed.",
      rebuild: "Rebuild the index",
      rebuildTitle: "Rebuild the index?",
      rebuildAbout:
        "The index is made again from the note files. The notes do not change, and what you confirmed or refused stays decided.",
      rebuildYes: "Yes, rebuild the index",
      rebuilt: "The index is rebuilt.",
      rebuiltProblems: (n: number) =>
        n === 1 ? "1 file could not be read." : `${n} files could not be read.`,
      changed: "This note changed since you looked at it. Read it again before you decide.",
    },
    waitingLink: (n: number, isMore: boolean) => {
      if (n === 0) return "No note waits for your yes";
      if (isMore) return `More than ${n} notes wait for your yes`;
      return n === 1 ? "1 note waits for your yes" : `${n} notes wait for your yes`;
    },
    waitingRead: "Looking for notes that wait for your yes…",
    waitingFailed: "The notes that wait for your yes could not be read.",
    reasonOf: (reason: string) => reason,
    openInbox: "Open the inbox",
    inbox: {
      title: "Inbox",
      about:
        "Notes that wait for your yes. A note is used in answers only after you confirm it. A refused one is kept with the reason you give.",
      waiting: "Waiting for your yes",
      none: "No note waits for your yes",
      noneAbout: "When the harness wants to remember something new, it puts it here first.",
      confirm: (title: string) => `Confirm: ${title}`,
      confirmTitle: "Confirm this note?",
      confirmAbout: "It will be used in answers from now on.",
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
        "Κάθε σημείωση του έργου είναι ένα σημείο, και κάθε είδος έχει τη στήλη του. Μια γραμμή ενώνει δύο σημειώσεις που έχουν σχέση. Ο πίνακας δείχνει τα ίδια με λέξεις.",
      canvas: (n: number) =>
        `Χάρτης ${n === 1 ? "1 σημείωσης" : `${n} σημειώσεων`}, κατά είδος. Τα βέλη τον μετακινούν, το συν τον μεγαλώνει, το πλην τον μικραίνει, και το μηδέν τα δείχνει όλα.`,
      columns: {
        working: "Προσωρινή",
        episodic: "Συμβάν",
        semantic: "Γνώση",
        procedural: "Τρόπος",
      },
      zoomIn: "Πιο κοντά",
      zoomOut: "Πιο μακριά",
      all: "Δείξε όλα",
      table: "Οι σημειώσεις ως πίνακας",
      note: "Σημείωση",
      layer: "Είδος",
      links: "Σχέσεις",
      waits: "Περιμένει το ναι σου",
      pinned: "Μένει πάντα",
      yes: "Ναι",
      no: "Όχι",
      chosen: "Η σημείωση που διάλεξες",
      chooseHint: "Διάλεξε μια σημείωση από τον πίνακα ή από τον χάρτη, για να τη διαβάσεις εδώ.",
      shown: (n: number) => (n === 1 ? "1 σημείωση στον χάρτη" : `${n} σημειώσεις στον χάρτη`),
      leftOut: (n: number, links: number) =>
        `${n === 1 ? "1 σημείωση δεν χώρεσε" : `${n} σημειώσεις δεν χώρεσαν`} στον χάρτη${links > 0 ? ` με ${links === 1 ? "1 σχέση" : `${links} σχέσεις`}` : ""}. Πρώτα μπαίνουν όσες μένουν πάντα, και μετά οι πιο νέες.`,
      empty: "Δεν υπάρχουν σημειώσεις ακόμη",
      emptyAbout: "Όταν η μνήμη κρατήσει σημειώσεις για αυτό το έργο, θα φαίνονται εδώ.",
    },
    about:
      "Όσα θυμάται το harness για αυτό το έργο, γραμμένα σε σημειώσεις. Ψάξε τις, δες από πού ήρθε η καθεμία, και πες ναι ή όχι σε όσες σε περιμένουν.",
    search: {
      field: "Τι ψάχνεις",
      how: "Πώς να γίνει η αναζήτηση",
      button: "Ψάξε",
      keyword: "Με λέξεις",
      hybrid: "Με νόημα",
      deep: "Και τα δύο",
      empty: "Γράψε πρώτα τι ψάχνεις.",
      about:
        "Με λέξεις βρίσκεις ακριβώς τη λέξη που έγραψες. Με νόημα βρίσκεις και σημειώσεις που λένε το ίδιο με άλλα λόγια.",
    },
    results: "Αποτελέσματα",
    count: (n: number) => (n === 1 ? "Βρέθηκε 1 σημείωση" : `Βρέθηκαν ${n} σημειώσεις`),
    none: "Δεν βρέθηκε καμία σημείωση που μπορείς να δεις εδώ",
    noneAbout:
      "Οι ιδιωτικές σημειώσεις, και όσες δεν πρέπει να τις δει το μοντέλο, δεν μπαίνουν ποτέ σε αυτή τη λίστα. Δεν μετριούνται καν.",
    meaningOff: "Η αναζήτηση με νόημα είναι κλειστή",
    meaningNoReason: "Η αναζήτηση έγινε με λέξεις. Το πρόγραμμα δεν είπε τον λόγο.",
    why: "Γιατί βρέθηκε",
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
      episodic: "Συμβάν: τι έγινε",
      semantic: "Γνώση: τι ισχύει",
      procedural: "Τρόπος: πώς γίνεται κάτι",
    },
    noteTitle: "Η σημείωση",
    writtenBy: "Γράφτηκε από",
    you: "εσένα",
    unknown: "δεν είναι γνωστό",
    program: (origin: string) => `ένα πρόγραμμα (${origin})`,
    change: "Άλλαξε τη σημείωση",
    notUsed: "δεν χρησιμοποιήθηκε",
    act: {
      correct: "Διόρθωσε αυτή τη σημείωση",
      correctAbout:
        "Η διόρθωση γράφεται σε νέα σημείωση. Όταν ισχύσει η νέα, η παλιά παύει να ισχύει, μαζί με όσα βγήκαν από αυτήν. Αν η σημείωση λέει τι ισχύει ή πώς γίνεται κάτι, περιμένει πρώτα το ναι σου στα εισερχόμενα.",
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
        "Σβήνεται το αρχείο της, και όσα ξέρει γι' αυτήν η αναζήτηση. Φεύγει αμέσως από κάθε απάντηση. Όσες σημειώσεις βγήκαν από αυτήν μπορεί να τη λένε ακόμη. Στο τέλος η σελίδα λέει πόσες είναι.",
      forgetStays:
        "Παλιά αντίγραφα του ledger μπορεί να την έχουν ακόμη. Μένουν στον φάκελο state/backups. Το harness δεν τα σβήνει μόνο του, και το πιο νέο είναι ο δρόμος της επιστροφής αν χαλάσει το ledger.",
      forgetYes: "Ναι, ξέχνα αυτή τη σημείωση",
      forgotten: "Ξεχάστηκε. Η σημείωση δεν είναι πια σε καμία απάντηση.",
      forgottenCopies: (n: number) =>
        n === 1
          ? "1 αντίγραφο του ledger την έχει ακόμη."
          : `${n} αντίγραφα του ledger την έχουν ακόμη.`,
      forgottenMade: (n: number) =>
        n === 1
          ? "1 σημείωση βγήκε από αυτήν και μπορεί να τη λέει ξανά."
          : `${n} σημειώσεις βγήκαν από αυτήν και μπορεί να τη λένε ξανά.`,
      cannotUndo: "Δεν γυρίζει πίσω: το αρχείο σβήνεται.",
      rebuild: "Φτιάξε ξανά το ευρετήριο",
      rebuildTitle: "Να φτιαχτεί ξανά το ευρετήριο;",
      rebuildAbout:
        "Το ευρετήριο είναι αυτό που χρησιμοποιεί η αναζήτηση. Φτιάχνεται ξανά από τα αρχεία των σημειώσεων. Οι σημειώσεις δεν αλλάζουν, και όσα αποφάσισες μένουν όπως είναι.",
      rebuildYes: "Ναι, φτιάξε το ξανά",
      rebuilt: "Το ευρετήριο φτιάχτηκε ξανά.",
      rebuiltProblems: (n: number) =>
        n === 1 ? "1 αρχείο δεν διαβάστηκε." : `${n} αρχεία δεν διαβάστηκαν.`,
      changed: "Η σημείωση άλλαξε από τότε που τη διάβασες. Διάβασέ την ξανά πριν αποφασίσεις.",
    },
    waitingRead: "Ψάχνω σημειώσεις που περιμένουν το ναι σου…",
    waitingFailed: "Δεν διαβάστηκε ποιες σημειώσεις περιμένουν το ναι σου.",
    waitingLink: (n: number, isMore: boolean) => {
      if (n === 0) return "Καμία σημείωση δεν περιμένει το ναι σου";
      if (isMore) return `Πάνω από ${n} σημειώσεις περιμένουν το ναι σου`;
      return n === 1 ? "1 σημείωση περιμένει το ναι σου" : `${n} σημειώσεις περιμένουν το ναι σου`;
    },
    // The program gives its reason of a hit in English; each form it gives has its Greek (see reason.ts).
    reasonOf: reasonInGreek,
    openInbox: "Άνοιξε τα εισερχόμενα",
    inbox: {
      title: "Εισερχόμενα",
      about:
        "Εδώ είναι οι σημειώσεις που περιμένουν το ναι σου. Καμία δεν χρησιμοποιείται σε απαντήσεις πριν πεις ναι. Αν πεις όχι, κρατιέται μαζί με τον λόγο που έγραψες.",
      waiting: "Περιμένουν το ναι σου",
      none: "Καμία σημείωση δεν περιμένει το ναι σου",
      noneAbout: "Όταν το harness θέλει να θυμάται κάτι νέο, το βάζει πρώτα εδώ.",
      confirm: (title: string) => `Ναι: ${title}`,
      confirmTitle: "Να ισχύει αυτή η σημείωση;",
      confirmAbout: "Από τώρα θα χρησιμοποιείται στις απαντήσεις.",
      confirmYes: "Ναι, να ισχύει",
      confirmed: "Ισχύει",
      confirmedNamed: (title: string) => `Ισχύει τώρα: ${title}`,
      refuse: (title: string) => `Όχι: ${title}`,
      refuseTitle: "Να μην ισχύει αυτή η σημείωση;",
      refuseAbout: "Κρατιέται μαζί με τον λόγο, και καμία απάντηση δεν τη χρησιμοποιεί.",
      subject: "Θέμα",
      why: "Γιατί",
      whyEmpty: "Γράψε γιατί λες όχι.",
      refuseYes: "Όχι, να μην ισχύει",
      refused: "Δεν ισχύει",
      refusedNamed: (title: string) => `Δεν ισχύει: ${title}`,
      changed:
        "Η σημείωση άλλαξε από τότε που την κοίταξες. Τώρα τη βλέπεις όπως είναι. Διάβασέ την και αποφάσισε ξανά.",
      more: "Δείξε κι άλλες",
    },
    loading: "Ψάχνω…",
    noProject:
      "Δεν είναι ανοιχτό έργο εδώ. Ξεκίνα τη σελίδα μέσα σε ένα έργο για να δεις τις σημειώσεις του.",
  },
);
