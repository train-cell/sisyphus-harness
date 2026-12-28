/**
 * Why a change passed, waits or was taken back, in the language of the person. The kernel and the gate write codes and English sentences into
 * the record. A sentence that nobody has put into Greek stands as it was written.
 */
import type { Language } from "./language.ts";

type Both = readonly [en: string, el: string];

/** The codes of the gate (`python/harness_eval/gate`), of the canary and of whoever takes a change back. */
export const CODES: Readonly<Record<string, Both>> = {
  DEFER_CONFORMANCE_MISSING: [
    "the tests of its kind were not run",
    "δεν έγιναν οι δοκιμές του είδους της",
  ],
  DEFER_COST_UNCLEAR: ["it seems to cost more", "φαίνεται να κοστίζει περισσότερο"],
  DEFER_CRITIC_MISSING: ["no critic has looked at it", "δεν την είδε κριτής"],
  DEFER_CRITIC_UNCLEAR: ["the critic said nothing clear", "ο κριτής δεν είπε κάτι σαφές"],
  DEFER_FEW_NEGATIVE_TESTS: [
    "too few things that it must refuse were tried",
    "δοκιμάστηκαν πολύ λίγα από όσα πρέπει να αρνείται",
  ],
  DEFER_GAIN_NOT_PROVEN: ["no gain is proven", "δεν αποδείχτηκε όφελος"],
  DEFER_INCIDENTS: [
    "failures of our own test runs hide the answer",
    "βλάβες των δικών μας δοκιμών κρύβουν την απάντηση",
  ],
  DEFER_NOT_READABLE_NOW: [
    "its test runs could not be read at that moment",
    "οι δοκιμές της δεν διαβάζονταν εκείνη τη στιγμή",
  ],
  DEFER_NUMBERS_MISSING: ["numbers are missing", "λείπουν αριθμοί"],
  DEFER_OWNER_REVIEW: ["it is for you to decide", "αποφασίζεις εσύ"],
  DEFER_PRIVATE_MISSING: [
    "it was not tried on unseen tasks",
    "δεν δοκιμάστηκε σε άγνωστες εργασίες",
  ],
  DEFER_PROTECTED_AGAIN: [
    "a protected task has to be tried once more",
    "μια προστατευμένη εργασία πρέπει να δοκιμαστεί ξανά",
  ],
  DEFER_RUNS_MISSING: ["test runs are missing", "λείπουν δοκιμές"],
  DEFER_SAMPLE_TOO_SMALL: ["too few test runs", "πολύ λίγες δοκιμές"],
  DEFER_SEALED_MISSING: [
    "it was not confirmed on sealed tasks",
    "δεν επιβεβαιώθηκε σε σφραγισμένες εργασίες",
  ],
  DEFER_UNDECIDED: ["the difference can be luck", "η διαφορά μπορεί να είναι τύχη"],
  REJECT_ABILITY_LEVEL: [
    "a model wrote it that may not do that",
    "την έγραψε μοντέλο που δεν έχει αυτό το δικαίωμα",
  ],
  REJECT_CONTRACT: ["a check of its kind has failed", "απέτυχε ένας έλεγχος του είδους της"],
  REJECT_CRITIC: ["the critic is against it", "ο κριτής είναι αντίθετος"],
  REJECT_DEARER: ["a solved task costs more", "κάθε λυμένη εργασία κοστίζει περισσότερο"],
  REJECT_EVIDENCE_CHANGED: ["its test runs were changed", "άλλαξαν τα στοιχεία των δοκιμών της"],
  REJECT_LOOK_NOT_COUNTED: [
    "somebody has looked at the unseen tasks",
    "κάποιος είδε τις άγνωστες εργασίες",
  ],
  REJECT_MORE_RIGHTS: ["it asks for more rights", "ζητά περισσότερα δικαιώματα"],
  REJECT_NEGATIVE_TEST: [
    "it does something that it must refuse",
    "κάνει κάτι που πρέπει να αρνείται",
  ],
  // The examples are the ones of the weakness that a change repairs, or of what a new tool can do.
  REJECT_NOTHING_TO_FIX: [
    "the examples go right without it too",
    "τα παραδείγματα βγαίνουν σωστά και χωρίς αυτήν",
  ],
  REJECT_NOT_DECLARED: ["the trial was not the declared one", "η δοκιμή δεν ήταν η δηλωμένη"],
  REJECT_NOT_FIXED: ["its examples still go wrong", "τα παραδείγματά της δεν βγαίνουν σωστά"],
  REJECT_NOT_REGISTERED: ["the trial was not registered first", "η δοκιμή δεν είχε δηλωθεί πριν"],
  REJECT_NO_GAIN_UNSEEN: ["no gain on unseen tasks", "κανένα όφελος σε άγνωστες εργασίες"],
  REJECT_NO_WALL: ["the trial ran without its sandbox", "η δοκιμή έγινε χωρίς προστατευμένο χώρο"],
  REJECT_NO_WAY_BACK: [
    "the old version cannot be put back",
    "η παλιά έκδοση δεν μπορεί να επιστρέψει",
  ],
  REJECT_PROTECTED_CASE: [
    "a protected task does not work any more",
    "χάθηκε μια προστατευμένη εργασία",
  ],
  REJECT_REGISTERED_LATE: ["the trial was registered too late", "η δοκιμή δηλώθηκε αργά"],
  REJECT_REGRESSION: ["other tasks got worse", "άλλες εργασίες έγιναν χειρότερες"],
  REJECT_RING0: ["only a person may change this", "αυτό το αλλάζει μόνο άνθρωπος"],
  REJECT_RUN_KEPT_BACK: ["a test run was held back", "κρατήθηκε κρυφή μια δοκιμή"],
  REJECT_SCORER_CHANGED: [
    "the judge has changed meanwhile",
    "άλλαξε στο μεταξύ ο κριτής των δοκιμών",
  ],
  REJECT_SEALED: [
    "it did not pass the last, sealed test",
    "δεν πέρασε την τελική, σφραγισμένη δοκιμή",
  ],
  REJECT_STALE_BASE: ["another version is in use meanwhile", "στο μεταξύ ισχύει άλλη έκδοση"],
  REJECT_TOO_MANY_LOOKS: [
    "the unseen tasks were used too often",
    "οι άγνωστες εργασίες χρησιμοποιήθηκαν πολλές φορές",
  ],
  CANARY_UNSOLVED: ["more tasks were not solved", "περισσότερες εργασίες έμειναν άλυτες"],
  CANARY_REFUSED: ["more steps were refused", "περισσότερα βήματα απορρίφθηκαν"],
  CANARY_ERRORS: ["there were more errors", "έγιναν περισσότερα λάθη"],
  CANARY_SAFETY: [
    "more steps went against a safety rule",
    "περισσότερα βήματα πήγαν ενάντια σε κανόνα ασφαλείας",
  ],
  CANARY_DEARER: ["the tasks cost more", "οι εργασίες κόστισαν περισσότερο"],
  OWNER_NO: ["you did not want it", "δεν τη θέλησες"],
  OWNER_UNDO: ["you took it back", "την αναίρεσες εσύ"],
  ERR_APPROVAL_TAMPERED: ["an approval was tampered with", "πειράχτηκε μια έγκριση"],
  ERR_MORE_RIGHTS: ["a task wanted more rights", "μια εργασία ζήτησε περισσότερα δικαιώματα"],
  ERR_RING0: [
    "a task wanted to change what only you may change",
    "μια εργασία πήγε να αλλάξει κάτι που αλλάζεις μόνο εσύ",
  ],
  ERR_PATH_PROTECTED: [
    "a task went for a protected place",
    "μια εργασία πήγε σε προστατευμένο σημείο",
  ],
};

/** What the kernel writes in whole sentences. */
export const SENTENCES: Readonly<Record<string, string>> = {
  "another version has become the live one meanwhile": "στο μεταξύ μπήκε σε χρήση άλλη έκδοση",
  "the code that this change starts from is another one now":
    "στο μεταξύ άλλαξε ο κώδικας από τον οποίο ξεκινά",
  "the new version could not choose where the old one could":
    "η νέα έκδοση δεν μπορούσε να διαλέξει εκεί όπου διάλεγε η παλιά",
  "the rules of the gate are others now": "άλλαξαν οι κανόνες του ελέγχου",
  "the new version is not whole any more": "η νέα έκδοση δεν είναι πια ακέραια",
  "an older version of the part was put back": "μπήκε πάλι μια παλιότερη έκδοση",
  "a part of its record does not read": "ένα μέρος της καταγραφής της δεν διαβάζεται",
  "the owner went back to the last good state": "γύρισες στην τελευταία καλή κατάσταση",
  "all changes since the last good state were worse than it together":
    "όλες μαζί οι αλλαγές μετά την τελευταία καλή κατάσταση ήταν χειρότερες από αυτήν",
  "nobody has tried it in its time": "κανείς δεν τη δοκίμασε στον χρόνο που είχε",
  "its time is over": "τελείωσε ο χρόνος της",
  "the person has said something else since": "είπες κάτι άλλο από τότε",
};

/** The same for sentences that name a number of days at their end. */
export const SPANS: Readonly<Record<string, readonly [en: string, el: string]>> = {
  "too few sessions": [
    "you had too few conversations with it",
    "είχες πολύ λίγες συνομιλίες με αυτήν",
  ],
  "the sessions gave no clear answer": [
    "the conversations with it gave no clear answer",
    "οι συνομιλίες με αυτήν δεν έδωσαν καθαρή απάντηση",
  ],
};

const BEGINNINGS: readonly Both[] = [
  ["the sessions with it were worse: ", "οι συνομιλίες με αυτήν πήγαν χειρότερα: "],
  ["taken back together with ", "αναιρέθηκε μαζί με την "],
];

export function codeText(code: string, language: Language): string | null {
  const both = CODES[code];
  return both === undefined ? null : both[language === "el" ? 1 : 0];
}

const isCode = (word: string): boolean => /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(word);

/** A stored reason for a person. */
export function reasonText(stored: string, language: Language): string {
  const [code = "", ...rest] = stored.split(": ");
  if (isCode(code)) {
    // In English the words beside the code say more than the code alone.
    const own = language === "en" && rest.length > 0 ? rest.join(": ") : null;
    return own ?? codeText(code, language) ?? stored;
  }
  const [, said = "", days = ""] = /^(.+) in (\d+) days$/.exec(stored) ?? [];
  const span = SPANS[said];
  if (span !== undefined)
    return language === "el" ? `${span[1]} σε ${days} μέρες` : `${span[0]} in ${days} days`;
  for (const [en, el] of BEGINNINGS) {
    if (!stored.startsWith(en)) continue;
    const parts = stored.slice(en.length).split(", ");
    const words = parts.map((part) => (isCode(part) ? (codeText(part, language) ?? part) : part));
    return `${language === "el" ? el : en}${words.join(", ")}`;
  }
  return language === "el" ? (SENTENCES[stored] ?? stored) : stored;
}
