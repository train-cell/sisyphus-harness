import { wordsOf } from "../../words/index.ts";

export const useReviewWords = wordsOf(
  {
    title: "Review",
    about:
      "Everything that waits for your yes or no. What has the largest consequence stands first, and then what ends soonest.",
    list: "Waiting for your decision",
    none: "Nothing waits for you",
    noneAbout:
      "When a run wants to do something that it may not do alone, or the harness wants to change itself, it stands here.",
    kinds: {
      external_action: "Something outside of this computer",
      worktree_merge: "Changes into the project",
      ring_1: "A change of the program itself",
      harness_change: "A change of the harness",
      ring_2b: "A new or changed plugin",
      ring_2a: "A change of instructions or settings",
      tool_exec: "A command",
      screenshot: "A picture of the screen",
      note: "A note that wants to be remembered",
    } as Readonly<Record<string, string>>,
    otherKind: "A question",
    ends: "Holds until",
    left: (time: string) => `${time} left`,
    over: "too old, the run asks again if it still needs it",
    look: "Look at it and decide",
    inTerminal: "Decide in the terminal:",
    unreadable:
      "Some changes cannot be read. They take no yes. The terminal shows them and can refuse them:",
    noChanges: "The changes of the harness did not come",
    noNotes: "The notes did not come",
    more: "Show more",
  },
  {
    title: "Έγκριση",
    about:
      "Όλα όσα περιμένουν το ναι ή το όχι σου. Πρώτο στέκει αυτό με τη μεγαλύτερη συνέπεια, και μετά αυτό που λήγει νωρίτερα.",
    list: "Περιμένουν την απόφασή σου",
    none: "Τίποτα δεν σε περιμένει",
    noneAbout:
      "Όταν μια εκτέλεση θέλει κάτι που δεν επιτρέπεται να κάνει μόνη της, ή το harness θέλει να αλλάξει τον εαυτό του, στέκει εδώ.",
    kinds: {
      external_action: "Κάτι έξω από αυτόν τον υπολογιστή",
      worktree_merge: "Αλλαγές μέσα στο έργο",
      ring_1: "Αλλαγή στο ίδιο το πρόγραμμα",
      harness_change: "Αλλαγή του harness",
      ring_2b: "Καινούργιο ή αλλαγμένο πρόσθετο",
      ring_2a: "Αλλαγή σε οδηγίες ή ρυθμίσεις",
      tool_exec: "Εντολή",
      screenshot: "Εικόνα της οθόνης",
      note: "Σημείωση που θέλει να μείνει στη μνήμη",
    },
    otherKind: "Ερώτηση",
    ends: "Ισχύει έως",
    left: (time) => `απομένουν ${time}`,
    over: "έληξε, η εκτέλεση ρωτά ξανά αν το χρειάζεται ακόμη",
    look: "Δες το και αποφάσισε",
    inTerminal: "Αποφάσισε στο τερματικό:",
    unreadable:
      "Μερικές αλλαγές δεν διαβάζονται και δεν παίρνουν ναι. Το τερματικό τις δείχνει και μπορεί να τις απορρίψει:",
    noChanges: "Οι αλλαγές του harness δεν ήρθαν",
    noNotes: "Οι σημειώσεις δεν ήρθαν",
    more: "Δείξε κι άλλα",
  },
);
