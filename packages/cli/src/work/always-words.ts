/** The words about a yes that counts from now on, in English and in Greek (decision D40). The surfaces and their tests read the same table. */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

export interface AlwaysWords {
  /** Beside the question about one command: what the third answer would mean. */
  readonly always: string;
  readonly offer: (kind: string) => string;
  readonly question: string;
  readonly kind: string;
  readonly exactly: (kind: string) => string;
  /** `except`: the options with which it asks again. */
  readonly andMore: (kind: string, except: string) => string;
  readonly where: string;
  readonly everywhere: string;
  readonly how: string;
  readonly asBefore: string;
  readonly rule: string;
  readonly back: string;
  readonly takenBackBy: (id: string) => string;
  readonly kept: (kind: string, id: string) => string;
  readonly cannot: (why: string) => string;
  readonly stillAsks: string;
  readonly noKind: string;
  readonly isAllowed: (id: string) => string;
  readonly otherFile: string;
  readonly unchanged: string;
  readonly takenBack: (id: string) => string;
  readonly byHand: (id: string, file: string) => string;
  readonly unknown: (id: string) => string;
  readonly needsTerminal: string;
}

const command = (words: string) => `\`${BRAND.command} ${words}\``;

const ENGLISH: AlwaysWords = {
  always: "always",
  offer: (kind) => `yes, and no more questions about ${kind}. You see the rule first`,
  question: "Allow this kind of command from now on?",
  kind: "allows",
  exactly: (kind) => `${kind}, with nothing before or after it`,
  andMore: (kind, except) =>
    `${kind}, and whatever follows on that line. With one of these you are asked again: ${except}`,
  where: "where",
  everywhere:
    "in every project, also one of somebody else that you open later, in tasks that may change files, until you take it back. What a project has behind these words, such as a script, can change, and you are not asked about that",
  how: "how",
  asBefore:
    "in the sandbox, as before. What only you may allow each time, such as a push, still asks you",
  rule: "rule",
  back: "take back",
  takenBackBy: (id) => `${command("rules")} lists it, ${command(`rules withdraw ${id}`)} ends it`,
  kept: (kind, id) =>
    `✓ ${kind} is allowed from now on (${command(`rules withdraw ${id}`)} ends it)`,
  cannot: (why) => `this cannot be allowed for good: ${why}`,
  stillAsks: "the kernel would still ask about it each time",
  noKind:
    "nobody could say in one line what else such a rule would allow. A yes for one time is possible, and a rule of your own in config/rules.toml",
  isAllowed: (id) => `this is allowed already, by the rule ${id}`,
  otherFile: "your rules have changed in the meantime, so nothing was written. Try it again",
  unchanged: "nothing was changed",
  takenBack: (id) => `✓ the rule ${id} is gone, so such a command asks you again`,
  byHand: (id, file) => `${id} is a rule that you have written yourself. Edit ${file} for it`,
  unknown: (id) => `there is no rule ${id}. ${command("rules")} lists yours`,
  needsTerminal: "only you can say this, at a terminal. Nobody can be asked here",
};

const GREEK: AlwaysWords = {
  always: "πάντα",
  offer: (kind) => `ναι, και δεν σε ξαναρωτά για ${kind}. Πρώτα βλέπεις τον κανόνα`,
  question: "Να επιτρέπεται αυτό το είδος εντολής από εδώ και πέρα;",
  kind: "επιτρέπει",
  exactly: (kind) => `${kind}, χωρίς τίποτα πριν ή μετά`,
  andMore: (kind, except) =>
    `${kind}, και ό,τι ακολουθεί στην ίδια γραμμή. Με μία από αυτές σε ρωτά ξανά: ${except}`,
  where: "πού",
  everywhere:
    "σε κάθε project, και σε ξένο που θα ανοίξεις αργότερα, σε εργασίες που μπορούν να αλλάζουν αρχεία, μέχρι να το πάρεις πίσω. Ό,τι έχει ένα project πίσω από αυτές τις λέξεις, όπως ένα script, μπορεί να αλλάξει, και γι' αυτό δεν σε ρωτά",
  how: "πώς",
  asBefore:
    "στο sandbox, όπως πριν. Για όσα επιτρέπεις μόνο εσύ κάθε φορά, όπως ένα push, σε ρωτά ακόμα",
  rule: "κανόνας",
  back: "αναίρεση",
  takenBackBy: (id) =>
    `το ${command("rules")} τον δείχνει, το ${command(`rules withdraw ${id}`)} τον τελειώνει`,
  kept: (kind, id) =>
    `✓ ${kind}: επιτρέπεται από εδώ και πέρα (το ${command(`rules withdraw ${id}`)} το τελειώνει)`,
  cannot: (why) => `αυτό δεν γίνεται να επιτραπεί για πάντα: ${why}`,
  stillAsks: "ο kernel θα ρωτούσε ξανά κάθε φορά",
  noKind:
    "κανείς δεν μπορεί να πει σε μία γραμμή τι άλλο θα επέτρεπε ένας τέτοιος κανόνας. Γίνεται ένα ναι για μία φορά, και ένας δικός σου κανόνας στο config/rules.toml",
  isAllowed: (id) => `αυτό επιτρέπεται ήδη, από τον κανόνα ${id}`,
  otherFile: "οι κανόνες σου άλλαξαν στο μεταξύ, και δεν γράφτηκε τίποτα. Δοκίμασε ξανά",
  unchanged: "δεν άλλαξε τίποτα",
  takenBack: (id) => `✓ ο κανόνας ${id} έφυγε, και τέτοια εντολή σε ξαναρωτά`,
  byHand: (id, file) => `ο ${id} είναι κανόνας που έγραψες εσύ. Άλλαξέ τον στο ${file}`,
  unknown: (id) => `δεν υπάρχει κανόνας ${id}. Το ${command("rules")} δείχνει τους δικούς σου`,
  needsTerminal: "μόνο εσύ μπορείς να το πεις, σε τερματικό. Εδώ δεν μπορεί να ρωτηθεί κανείς",
};

export const alwaysWordsOf = (language: Language | undefined): AlwaysWords =>
  language === "el" ? GREEK : ENGLISH;
