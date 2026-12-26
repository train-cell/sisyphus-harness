import { wordsOf } from "../../words/index.ts";

/** Why a file does not come back, as the record says it. The page knows these sentences, and any other one stays as it is. */
const LEFT_EN = {
  "changed after the harness by somebody else, so it stays":
    "somebody else changed it after the harness, so it stays as it is now",
  "taken away after the harness by somebody else, so it does not come back":
    "somebody else took it away after the harness, so it does not come back",
  "its content was not kept, so it is not touched": "its content was not kept, so it stays",
  "it is too long to be kept, so it could not come back": "it is too long to be kept",
  "the project has more files than the snapshots keep: the rest is not known":
    "the project has more files than the harness keeps, so nobody knows the rest",
};
const LEFT_EL: Readonly<Record<keyof typeof LEFT_EN, string>> = {
  "changed after the harness by somebody else, so it stays":
    "το άλλαξε κάποιος άλλος μετά το πρόγραμμα, άρα μένει όπως είναι τώρα",
  "taken away after the harness by somebody else, so it does not come back":
    "το αφαίρεσε κάποιος άλλος μετά το πρόγραμμα, άρα δεν επιστρέφει",
  "its content was not kept, so it is not touched":
    "το περιεχόμενό του δεν κρατήθηκε, άρα μένει όπως είναι",
  "it is too long to be kept, so it could not come back": "είναι πολύ μεγάλο για να κρατηθεί",
  "the project has more files than the snapshots keep: the rest is not known":
    "το έργο έχει περισσότερα αρχεία από όσα κρατά το πρόγραμμα, άρα κανείς δεν ξέρει τα υπόλοιπα",
};

export const useActionWords = wordsOf(
  {
    title: "What you can do with this run",
    look: {
      title: "Look at",
      about: "This page only shows what the run did. It changes nothing, and nothing runs.",
      figures: "What the model had in this turn",
      waterfall: "The steps in time",
      run: "The whole run",
    },
    replay: {
      title: "Replay the recording",
      about:
        "Shows again what this run said and did, in its order, from the record. Nothing is sent and nothing changes. It is not the run happening again.",
      start: "Replay the recording",
      stop: "Stop the replay",
      played: (shown: string, all: string) => `Recording: ${shown} of ${all} events shown`,
      plays: "The recording plays.",
      ended: "The recording has ended.",
      list: "What the recording shows",
      last: (most: number) =>
        `Only the last ${most} entries stand here. The page of the run has all.`,
      none: "This run has no recorded events to replay.",
    },
    fork: {
      title: "Fork from this turn",
      about:
        "Starts a new conversation with the words up to this turn. This run and this project do not change. What the new conversation does not have is said here first.",
      reading: "Reading what the fork would not have…",
      noLook:
        "Nothing of this turn was kept, so it cannot be said what the fork would lack. No fork is made.",
      way: "What comes along",
      ways: {
        words: ["The words only", "The files stay as they are in the project now."],
        files: [
          "The words and the files of this turn",
          "They go into a copy of the project, on a branch of its own.",
        ],
      },
      noFiles: "The folder of the project is not there, so no files can come along.",
      gaps: "What the fork does not have",
      noGaps: "Nothing is missing that the record knows of.",
      back: (files: number) =>
        files === 0
          ? "No file has to be brought back."
          : files === 1
            ? "1 file is brought back in the copy to how it was."
            : `${files} files are brought back in the copy to how they were.`,
      left: LEFT_EN as Readonly<Record<string, string>>,
      wholeCommand: "A command",
      gap: {
        folderGone: (folder: string) =>
          `The folder of the project is not there any more: ${folder}`,
        contextNotKept: "Nothing was kept of the state of the files at this turn.",
        baseMoved: (was: string, now: string) =>
          `The project was at ${was} then and is at ${now} now. The files are the ones of now.`,
        baseMovedCopied: (was: string, now: string) =>
          `The project was at ${was} then and is at ${now} now. The copy has what this conversation changed, and the other files are the ones of now.`,
        noCommit: "no commit",
        filesMoved: (was: number, now: number) =>
          `${was === 1 ? "1 file" : `${was} files`} had changes then, ${now} now. The files are the ones of now.`,
        filesNotKept:
          "The runs of this conversation kept no copies of files, so what they changed is not brought back.",
        othersChanged: (files: number, paths: string) =>
          files === 1
            ? `1 file that is in no commit and not from this conversation does not come along: ${paths}`
            : `${files} files that are in no commit and not from this conversation do not come along: ${paths}`,
        modelDiffers: (was: string, now: string) =>
          `The run worked with ${was}. A new run takes the usual model, ${now}.`,
        partsNotKept:
          "The versions of the parts of the harness that the run worked with were not kept.",
      },
      pins: "What the record has of this turn",
      pin: {
        commit: (sha: string) => `The commit: ${sha}`,
        noCommit: "The commit: none was kept",
        changed: (files: number) => `Files with changes that no commit has: ${files}`,
        noChanged: "Files with changes that no commit has: not kept",
        contract: "The goal, the mode and the limits of the run: kept",
        model: (name: string) => `The model: ${name}`,
        noModel: "The model: not kept",
        tools: (count: number) => `Tools that the model had: ${count}`,
        noTools: "Tools that the model had: not kept",
        parts: (count: number) => `Parts of the harness with their versions: ${count}`,
        noParts: "Parts of the harness with their versions: not kept",
      },
      question: "Make a new conversation from this turn?",
      dialog:
        "No approval of this run comes along, and the new conversation has its own budget. Every action is asked again. What this run did outside this computer is not done again.",
      dialogFiles:
        "The files of this turn go into a copy of the project. The project does not change.",
      button: "Fork from this turn…",
      yes: "Make the new conversation",
      done: (id: string) =>
        `The new conversation is made: ${id}. It has its own budget, and every action is asked again.`,
      copy: (folder: string, branch: string) =>
        `Its files stand in ${folder}, on the branch ${branch}.`,
      nextTitle: "The next task in a copy of its own",
      nextAbout:
        "The task begins in the new conversation and works in a copy of the project, on a branch of its own. The project itself is not changed.",
      nextGoal: "The task",
      nextEmpty: "Write the task first. Then the button for it appears.",
      nextQuestion: "Begin this task in a copy of its own?",
      nextDialog:
        "The task works in a copy of the project. Its approvals and its budget are its own, and every action is asked again.",
      nextButton: "Begin in a copy of its own…",
      nextYes: "Begin the task in a copy of its own",
      nextDone: "The task has begun in a copy of its own, in the new conversation.",
    },
    again: {
      title: "Run again",
      about: "Starts a new run with the same goal. It is a new run, not this one going on.",
      button: "Run again…",
      noMode:
        "This run used a mode that this page cannot start again, so no run is started from here.",
      elsewhere: (here: string) =>
        `This run belongs to another project. This page begins runs in ${here}. Open the page from the folder of the other project to run this goal again.`,
      nowhere:
        "This page was not opened in a project, so no run is started from here. Open it from the folder of the project.",
      question: "Run this goal again?",
      mode: (name: string, about: string) => `Mode: ${name}. ${about}`,
      takesOver:
        "The new run has the goal and the mode of the first one, and works on the files as they are now.",
      leaves:
        "It has the usual limits, checks and skills, not the ones that were named for the first run.",
      places: (places: string) =>
        `The first run was held to these places: ${places}. The new one is not held to them.`,
      talk: "The first run went on with a conversation. The new one begins without what was said there.",
      model: (name: string) =>
        `The first run worked with ${name}. The new one takes the model that is chosen now, and a model may answer differently.`,
      noModel: "A model may answer differently this time.",
      stays: "Like the first run, it uses only models on this computer.",
      costs: "It costs money or time.",
      tokens: (tokens: string) => `The first run used ${tokens} tokens.`,
      tokensLeast: (tokens: string) => `The first run used ${tokens} tokens or more.`,
      took: (time: string) => `The first run took ${time}.`,
      notMeasured: "What the first run cost is not measured.",
      outside:
        "What the first run did outside this computer may be done again. You are asked before it.",
      yes: "Start the new run",
      done: "The new run has begun.",
      open: "Open the new run",
    },
  },
  {
    title: "Τι μπορείς να κάνεις με αυτή την εκτέλεση",
    look: {
      title: "Κοίτα",
      about:
        "Αυτή η σελίδα δείχνει μόνο τι έκανε η εκτέλεση. Δεν αλλάζει τίποτα και δεν τρέχει τίποτα.",
      figures: "Τι είχε το μοντέλο σε αυτόν τον γύρο",
      waterfall: "Τα βήματα με τον χρόνο τους",
      run: "Ολόκληρη η εκτέλεση",
    },
    replay: {
      title: "Ξαναπαίξε την καταγραφή",
      about:
        "Δείχνει ξανά όσα είπε και έκανε αυτή η εκτέλεση, με τη σειρά τους, από την καταγραφή. Δεν στέλνεται τίποτα και δεν αλλάζει τίποτα. Δεν είναι η εκτέλεση που τρέχει ξανά.",
      start: "Ξαναπαίξε την καταγραφή",
      stop: "Σταμάτα την αναπαραγωγή",
      played: (shown: string, all: string) => `Καταγραφή: δείχνονται ${shown} από ${all} γεγονότα`,
      plays: "Η καταγραφή παίζει.",
      ended: "Η καταγραφή τελείωσε.",
      list: "Τι δείχνει η καταγραφή",
      last: (most: number) =>
        `Εδώ στέκονται μόνο οι τελευταίες ${most} εγγραφές. Η σελίδα της εκτέλεσης τις έχει όλες.`,
      none: "Αυτή η εκτέλεση δεν έχει καταγεγραμμένα γεγονότα για αναπαραγωγή.",
    },
    fork: {
      title: "Διακλάδωσε από αυτόν τον γύρο",
      about:
        "Ξεκινά μια νέα συνομιλία με τα λόγια ως αυτόν τον γύρο. Αυτή η εκτέλεση και αυτό το έργο δεν αλλάζουν. Πρώτα λέγεται τι δεν θα έχει η νέα συνομιλία.",
      reading: "Διαβάζεται τι δεν θα είχε η διακλάδωση…",
      noLook:
        "Δεν κρατήθηκε τίποτα από αυτόν τον γύρο, οπότε δεν λέγεται τι θα έλειπε. Η διακλάδωση δεν γίνεται.",
      way: "Τι έρχεται μαζί",
      ways: {
        words: ["Μόνο τα λόγια", "Τα αρχεία μένουν όπως είναι τώρα στο έργο."],
        files: [
          "Τα λόγια και τα αρχεία αυτού του γύρου",
          "Πηγαίνουν σε αντίγραφο του έργου, σε κλάδο δικό του.",
        ],
      },
      noFiles: "Ο φάκελος του έργου δεν υπάρχει, άρα δεν μπορούν να έρθουν αρχεία μαζί.",
      gaps: "Τι δεν έχει η διακλάδωση",
      noGaps: "Δεν λείπει τίποτα από όσα ξέρει η καταγραφή.",
      back: (files: number) =>
        files === 0
          ? "Κανένα αρχείο δεν χρειάζεται να επιστρέψει."
          : files === 1
            ? "1 αρχείο επιστρέφει στο αντίγραφο όπως ήταν."
            : `${files} αρχεία επιστρέφουν στο αντίγραφο όπως ήταν.`,
      left: LEFT_EL as Readonly<Record<string, string>>,
      wholeCommand: "Μια εντολή",
      gap: {
        folderGone: (folder: string) => `Ο φάκελος του έργου δεν υπάρχει πια: ${folder}`,
        contextNotKept: "Δεν κρατήθηκε τίποτα για την κατάσταση των αρχείων σε αυτόν τον γύρο.",
        baseMoved: (was: string, now: string) =>
          `Το έργο ήταν στο ${was} τότε και είναι στο ${now} τώρα. Τα αρχεία είναι τα τωρινά.`,
        baseMovedCopied: (was: string, now: string) =>
          `Το έργο ήταν στο ${was} τότε και είναι στο ${now} τώρα. Το αντίγραφο έχει όσα άλλαξε αυτή η συνομιλία, και τα άλλα αρχεία είναι τα τωρινά.`,
        noCommit: "κανένα commit",
        filesMoved: (was: number, now: number) =>
          `Τότε ${was === 1 ? "είχε αλλαγές 1 αρχείο" : `είχαν αλλαγές ${was} αρχεία`}, τώρα ${now}. Τα αρχεία είναι τα τωρινά.`,
        filesNotKept:
          "Οι εκτελέσεις αυτής της συνομιλίας δεν κράτησαν αντίγραφα αρχείων, άρα όσα άλλαξαν δεν επιστρέφουν.",
        othersChanged: (files: number, paths: string) =>
          files === 1
            ? `1 αρχείο που δεν είναι σε commit ούτε από αυτή τη συνομιλία δεν έρχεται μαζί: ${paths}`
            : `${files} αρχεία που δεν είναι σε commit ούτε από αυτή τη συνομιλία δεν έρχονται μαζί: ${paths}`,
        modelDiffers: (was: string, now: string) =>
          `Η εκτέλεση δούλεψε με το ${was}. Μια νέα εκτέλεση παίρνει το συνηθισμένο μοντέλο, το ${now}.`,
        partsNotKept:
          "Οι εκδόσεις των μερών του προγράμματος με τα οποία δούλεψε η εκτέλεση δεν κρατήθηκαν.",
      },
      pins: "Τι έχει η καταγραφή από αυτόν τον γύρο",
      pin: {
        commit: (sha: string) => `Το commit: ${sha}`,
        noCommit: "Το commit: δεν κρατήθηκε κανένα",
        changed: (files: number) => `Αρχεία με αλλαγές που δεν είναι σε commit: ${files}`,
        noChanged: "Αρχεία με αλλαγές που δεν είναι σε commit: δεν κρατήθηκε",
        contract: "Ο στόχος, η λειτουργία και τα όρια της εκτέλεσης: κρατήθηκαν",
        model: (name: string) => `Το μοντέλο: ${name}`,
        noModel: "Το μοντέλο: δεν κρατήθηκε",
        tools: (count: number) => `Εργαλεία που είχε το μοντέλο: ${count}`,
        noTools: "Εργαλεία που είχε το μοντέλο: δεν κρατήθηκε",
        parts: (count: number) => `Μέρη του προγράμματος με την έκδοσή τους: ${count}`,
        noParts: "Μέρη του προγράμματος με την έκδοσή τους: δεν κρατήθηκε",
      },
      question: "Να γίνει νέα συνομιλία από αυτόν τον γύρο;",
      dialog:
        "Καμία έγκριση από αυτή την εκτέλεση δεν έρχεται μαζί, και η νέα συνομιλία έχει δικό της όριο κόστους. Κάθε ενέργεια ζητιέται ξανά. Ό,τι έκανε αυτή η εκτέλεση έξω από αυτόν τον υπολογιστή δεν ξαναγίνεται.",
      dialogFiles:
        "Τα αρχεία αυτού του γύρου πηγαίνουν σε αντίγραφο του έργου. Το ίδιο το έργο δεν αλλάζει.",
      button: "Διακλάδωσε από αυτόν τον γύρο…",
      yes: "Φτιάξε τη νέα συνομιλία",
      done: (id: string) =>
        `Η νέα συνομιλία φτιάχτηκε: ${id}. Έχει δικό της όριο κόστους, και κάθε ενέργεια ζητιέται ξανά.`,
      copy: (folder: string, branch: string) =>
        `Τα αρχεία της βρίσκονται στο ${folder}, στον κλάδο ${branch}.`,
      nextTitle: "Η επόμενη εργασία σε δικό της αντίγραφο",
      nextAbout:
        "Η εργασία αρχίζει στη νέα συνομιλία και δουλεύει σε αντίγραφο του έργου, σε κλάδο δικό της. Το ίδιο το έργο δεν αλλάζει.",
      nextGoal: "Η εργασία",
      nextEmpty: "Γράψε πρώτα την εργασία. Μετά εμφανίζεται το κουμπί της.",
      nextQuestion: "Να ξεκινήσει αυτή η εργασία σε δικό της αντίγραφο;",
      nextDialog:
        "Η εργασία δουλεύει σε αντίγραφο του έργου. Οι εγκρίσεις και το όριο κόστους της είναι δικά της, και κάθε ενέργεια ζητιέται ξανά.",
      nextButton: "Ξεκίνα σε δικό της αντίγραφο…",
      nextYes: "Ξεκίνα την εργασία σε δικό της αντίγραφο",
      nextDone: "Η εργασία ξεκίνησε σε δικό της αντίγραφο, στη νέα συνομιλία.",
    },
    again: {
      title: "Τρέξ' το ξανά",
      about:
        "Ξεκινά νέα εκτέλεση με τον ίδιο στόχο. Είναι νέα εκτέλεση, όχι η ίδια που συνεχίζεται.",
      button: "Τρέξ' το ξανά…",
      noMode:
        "Αυτή η εκτέλεση είχε λειτουργία που δεν ξεκινά από αυτή τη σελίδα, οπότε δεν ξεκινά νέα από εδώ.",
      elsewhere: (here: string) =>
        `Αυτή η εκτέλεση ανήκει σε άλλο έργο. Αυτή η σελίδα ξεκινά εκτελέσεις στο ${here}. Άνοιξε τη σελίδα από τον φάκελο του άλλου έργου για να τρέξει ξανά αυτός ο στόχος.`,
      nowhere:
        "Αυτή η σελίδα δεν άνοιξε μέσα σε έργο, οπότε δεν ξεκινά εκτέλεση από εδώ. Άνοιξέ την από τον φάκελο του έργου.",
      question: "Να τρέξει ξανά αυτός ο στόχος;",
      mode: (name: string, about: string) => `Λειτουργία: ${name}. ${about}`,
      takesOver:
        "Η νέα εκτέλεση έχει τον στόχο και τη λειτουργία της πρώτης, και δουλεύει στα αρχεία όπως είναι τώρα.",
      leaves:
        "Έχει τα συνηθισμένα όρια, τους συνηθισμένους ελέγχους και τις συνηθισμένες δεξιότητες, όχι όσα ορίστηκαν για την πρώτη.",
      places: (places: string) =>
        `Η πρώτη εκτέλεση έπρεπε να μείνει σε αυτά τα σημεία: ${places}. Η νέα δεν περιορίζεται σε αυτά.`,
      talk: "Η πρώτη εκτέλεση συνέχισε μια συνομιλία. Η νέα αρχίζει χωρίς όσα ειπώθηκαν εκεί.",
      model: (name: string) =>
        `Η πρώτη εκτέλεση δούλεψε με το ${name}. Η νέα παίρνει το μοντέλο που είναι τώρα επιλεγμένο, και ένα μοντέλο μπορεί να απαντήσει αλλιώς.`,
      noModel: "Ένα μοντέλο μπορεί να απαντήσει αλλιώς αυτή τη φορά.",
      stays: "Όπως η πρώτη, χρησιμοποιεί μόνο μοντέλα σε αυτόν τον υπολογιστή.",
      costs: "Κοστίζει χρήματα ή χρόνο.",
      tokens: (tokens: string) => `Η πρώτη εκτέλεση χρησιμοποίησε ${tokens} tokens.`,
      tokensLeast: (tokens: string) =>
        `Η πρώτη εκτέλεση χρησιμοποίησε ${tokens} tokens ή περισσότερα.`,
      took: (time: string) => `Η πρώτη εκτέλεση κράτησε ${time}`,
      notMeasured: "Το κόστος της πρώτης εκτέλεσης δεν έχει μετρηθεί.",
      outside:
        "Ό,τι έκανε η πρώτη εκτέλεση έξω από αυτόν τον υπολογιστή μπορεί να γίνει ξανά. Θα ερωτηθείς πριν γίνει.",
      yes: "Ξεκίνα τη νέα εκτέλεση",
      done: "Η νέα εκτέλεση ξεκίνησε.",
      open: "Άνοιξε τη νέα εκτέλεση",
    },
  },
);
