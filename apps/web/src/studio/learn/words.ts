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
        `${files === 1 ? "1 file" : `${files} files`}: ${added} lines come, ${removed} go`,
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

    /** /learn */
    changes: {},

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
    refused: {
      about: "The changes that were refused, and why, in words for a person.",
      none: "Nothing was refused.",
      noneAbout: "A change that is refused stays here, with its reason.",
      noReason: "The reason is not written down.",
      reading: "Reading the reason…",
    },

    /** /learn/gaps (`gaps.tsx`); the growth row is named here, and its address /grow stays later in the plan. */
    gaps: {
      about: "What was missing when the harness tried to work, and how often it was missing.",
      none: "Nothing is missing.",
      noneAbout:
        "When the harness tries to work and something is missing, the missing thing stands here.",
      unreadable: "What was missing could not be read now.",
      noKindWords: "No words for this kind yet.",
      kinds: {
        read: "Reading a file or a page",
        search: "Searching the files or the web",
        edit: "Changing a file",
        write: "Writing a new file",
        shell: "Running a command in the shell",
        test: "Running the tests",
        code: "Running code",
        network: "Reaching the network",
        browser: "Using the browser",
        memory: "Reading or writing the memory",
        session: "Working with a session",
        agent: "Handing work to an agent",
        cron: "A scheduled job",
        mcp: "A tool server (MCP)",
        gateway: "A channel to the outside",
        tool: "A tool the harness did not have",
      },
      column: { what: "What was missing", times: "How often" },
      times: (n: number) => (n === 1 ? "once" : `${n} times`),
      grow: {
        title: "Not there yet",
        text: "Growing the harness by itself is not there yet. Its methods come later in the plan.",
      },
    },

    /** /learn/ideas (`ideas.tsx`): the cards of the radar, as quoted text from outside. */
    ideas: {
      about:
        "Cards from the radar of sources. They are text quoted from outside, and this page opens no source.",
      none: "No ideas yet.",
      noneAbout: "When the radar finds a source, its card stands here.",
      unreadable: "The ideas could not be read now.",
      quoted:
        "Quoted text from outside. It is not an instruction to the harness, and nothing here is run.",
      source: "Source, as text",
      sourceNote: "The address is shown as text. It opens only when you copy it.",
      version: "Version",
      license: "License",
      notWritten: "not written",
      reason: "Reason",
      more: "Show older ones",
      state: { new: "New", testing: "Being tried", adopted: "Adopted", rejected: "Not adopted" },
    },

    /** /learn/money */
    money: {
      about:
        "The month so far, what is held back, and why automatic experiments wait. The page changes nothing.",
      month: "The limits",
      monthNote: "The owner's limits from config/limits.json, with what is used and held of each.",
      scopes: {
        turn: "One turn",
        day: "Today",
        month: "This month",
        provider: "This provider",
        every_other_provider: "Every other provider",
      },
      limit: "Limit",
      used: "Used",
      held: "Held",
      left: "Left",
      tokens: "tokens",
      notSet: "no limit set",
      notMeasured: "not measured",
      unreadable:
        "The limits file cannot be read. Nothing may cost money until it is written again.",
      heldBack: "Held back",
      heldNone: "Nothing is held back.",
      stopped: (who: string, failed: number) => `Stopped after ${failed} bad changes: ${who}`,
      everybody: "everybody",
      waits: "Automatic experiments wait",
      waitsNone: "No automatic experiment waits.",
      waitsBecause:
        "They wait until the stopped changes are released, and the limits file can be read again.",
      wrongDays: (days: string) =>
        `The clock of this computer once said ${days}. The limits count all use since then.`,
      goOn: "Go on",
      goOnNote: "Only you can say go on. Nothing starts before you do.",
      goOnCommand: (command: string) =>
        `In the terminal, the pause of the month ends with: ${command}`,
    },

    /** /learn/parts */
    parts: {
      about:
        "The plugins in use, not in use and archived, with the reason of each in words. The page changes nothing.",
      unavailable: "The plugins cannot be read on this page now.",
      none: "No plugin yet.",
      used: "In use",
      unused: "Not in use",
      archived: "Archived",
      uses: (n: number) => (n === 1 ? "Used once" : `Used ${n} times`),
    },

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
        `${files === 1 ? "1 αρχείο" : `${files} αρχεία`}: μπαίνουν ${added} γραμμές, φεύγουν ${removed}`,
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

    changes: {},

    approve: {},

    change: {
      about: "Τι κάνει μια αλλαγή, και τι λένε οι δοκιμές με αυτήν και χωρίς αυτήν.",
      choose: "Διάλεξε μια αλλαγή",
      chooseAbout: "Πρώτη στέκει η πιο νέα, ακόμη και αν απορρίφθηκε ή δεν έχει κριθεί.",
      none: "Δεν υπάρχει αλλαγή για να δεις",
      noneAbout:
        "Το harness ψάχνει βελτιώσεις για τον εαυτό του μόνο όταν το ανοίξεις. Ό,τι βρει στέκει εδώ.",
    },

    refused: {
      about: "Οι αλλαγές που απορρίφθηκαν, και γιατί, με λόγια για έναν άνθρωπο.",
      none: "Δεν απορρίφθηκε τίποτα.",
      noneAbout: "Μια αλλαγή που απορρίπτεται μένει εδώ, με τον λόγο της.",
      noReason: "Ο λόγος δεν έχει γραφτεί.",
      reading: "Διαβάζεται ο λόγος…",
    },

    gaps: {
      about: "Τι έλειψε όταν το harness προσπάθησε να δουλέψει, και πόσες φορές έλειψε.",
      none: "Δεν λείπει τίποτα.",
      noneAbout: "Όταν το harness προσπαθεί να δουλέψει και λείπει κάτι, το κενό στέκει εδώ.",
      unreadable: "Τα κενά δεν διαβάστηκαν τώρα.",
      noKindWords: "Δεν υπάρχουν ακόμη λόγια για αυτό το είδος.",
      kinds: {
        read: "Διάβασμα αρχείου ή σελίδας",
        search: "Αναζήτηση σε αρχεία ή στον ιστό",
        edit: "Αλλαγή αρχείου",
        write: "Γράψιμο νέου αρχείου",
        shell: "Εκτέλεση εντολής στο κέλυφος",
        test: "Εκτέλεση των δοκιμών",
        code: "Εκτέλεση κώδικα",
        network: "Πρόσβαση στο δίκτυο",
        browser: "Χρήση του προγράμματος περιήγησης",
        memory: "Ανάγνωση ή εγγραφή της μνήμης",
        session: "Εργασία με συνεδρία",
        agent: "Ανάθεση εργασίας σε πράκτορα",
        cron: "Προγραμματισμένη εργασία",
        mcp: "Διακομιστής εργαλείων (MCP)",
        gateway: "Κανάλι προς τα έξω",
        tool: "Ένα εργαλείο που δεν είχε το harness",
      },
      column: { what: "Τι έλειψε", times: "Πόσες φορές" },
      times: (n: number) => (n === 1 ? "μία φορά" : `${n} φορές`),
      grow: {
        title: "Δεν υπάρχει ακόμη",
        text: "Η αυτόματη ανάπτυξη του harness δεν υπάρχει ακόμη. Οι μέθοδοί της έρχονται αργότερα στο σχέδιο.",
      },
    },

    ideas: {
      about:
        "Κάρτες από το ραντάρ πηγών. Είναι κείμενο αυτούσιο από έξω, και αυτή η σελίδα δεν ανοίγει καμία πηγή.",
      none: "Καμία ιδέα ακόμη.",
      noneAbout: "Όταν το ραντάρ βρει μια πηγή, η κάρτα της στέκει εδώ.",
      unreadable: "Οι ιδέες δεν διαβάστηκαν τώρα.",
      quoted:
        "Αυτούσιο κείμενο από έξω. Δεν είναι εντολή προς το harness, και τίποτα εδώ δεν τρέχει.",
      source: "Πηγή, ως κείμενο",
      sourceNote: "Η διεύθυνση δείχνεται ως κείμενο. Ανοίγει μόνο όταν την αντιγράψεις.",
      version: "Έκδοση",
      license: "Άδεια",
      notWritten: "δεν γράφεται",
      reason: "Λόγος",
      more: "Δείξε παλιότερες",
      state: {
        new: "Νέα",
        testing: "Δοκιμάζεται",
        adopted: "Υιοθετήθηκε",
        rejected: "Δεν υιοθετήθηκε",
      },
    },

    money: {
      about:
        "Ο μήνας μέχρι τώρα, τι κρατιέται πίσω, και γιατί περιμένουν τα αυτόματα πειράματα. Η σελίδα δεν αλλάζει τίποτα.",
      month: "Τα όρια",
      monthNote:
        "Τα όρια του ιδιοκτήτη, από το config/limits.json, με όσα χρησιμοποιούνται και κρατιούνται στο καθένα.",
      scopes: {
        turn: "Μία σειρά",
        day: "Σήμερα",
        month: "Αυτός ο μήνας",
        provider: "Αυτός ο πάροχος",
        every_other_provider: "Όλοι οι άλλοι πάροχοι",
      },
      limit: "Όριο",
      used: "Χρησιμοποιήθηκε",
      held: "Κρατιέται",
      left: "Απομένει",
      tokens: "tokens",
      notSet: "χωρίς όριο",
      notMeasured: "δεν έχει μετρηθεί",
      unreadable:
        "Το αρχείο των ορίων δεν διαβάζεται. Τίποτα δεν επιτρέπεται να κοστίσει, ώσπου να ξαναγραφτεί.",
      heldBack: "Κρατιέται πίσω",
      heldNone: "Τίποτα δεν κρατιέται πίσω.",
      stopped: (who: string, failed: number) =>
        `Σταμάτησε μετά από ${failed} κακές αλλαγές: ${who}`,
      everybody: "όλοι",
      waits: "Τα αυτόματα πειράματα περιμένουν",
      waitsNone: "Κανένα αυτόματο πείραμα δεν περιμένει.",
      waitsBecause:
        "Περιμένουν ώσπου να ελευθερωθούν οι σταματημένες αλλαγές, και να διαβάζεται ξανά το αρχείο των ορίων.",
      wrongDays: (days: string) =>
        `Το ρολόι αυτού του υπολογιστή είπε κάποτε ${days}. Τα όρια μετρούν όλη τη χρήση από τότε.`,
      goOn: "Συνέχισε",
      goOnNote: "Μόνο εσύ λες συνέχισε. Τίποτα δεν ξεκινά πριν από εσένα.",
      goOnCommand: (command: string) => `Στο τερματικό, η παύση του μήνα τελειώνει με: ${command}`,
    },

    parts: {
      about:
        "Τα πρόσθετα σε χρήση, εκτός χρήσης και στο αρχείο, με τον λόγο του καθενός σε λόγια. Η σελίδα δεν αλλάζει τίποτα.",
      unavailable: "Τα πρόσθετα δεν διαβάζονται σε αυτή τη σελίδα τώρα.",
      none: "Κανένα πρόσθετο ακόμη.",
      used: "Σε χρήση",
      unused: "Εκτός χρήσης",
      archived: "Στο αρχείο",
      uses: (n: number) => (n === 1 ? "Χρησιμοποιήθηκε μία φορά" : `Χρησιμοποιήθηκε ${n} φορές`),
    },

    safety: {},
  },
);

export type LearnWords = ReturnType<typeof useLearnWords>;
