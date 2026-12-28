/** What `plugin look`, `plugin add` and `plugin bundle` say about skills and model profiles, in both languages (plan §12 "Bundles", §16.5). */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;

const EN = {
  skill: "skill, only text",
  profile: "profile of a model",
  asksFor: (tools: string) => `it asks for ${tools}. A skill gets no right from that`,
  onlyByName: "only a person calls it, by its name",
  model: (id: string, version: string) => `for the model ${id}, version ${version}`,
  state: {
    new: "you have none with this name",
    same: "you have this very one already",
    different: "you have ANOTHER one with this name",
  },
  /** What has its place already. */
  other: {
    kept: (id: string) => `it cannot come: ${id} comes with the harness, and has this name`,
    stored: (id: string) => `it cannot come: ${id} is a part in your store, and has this name`,
    own: (path: string) =>
      `it cannot come: the name of your ${path} counts as the same name, and with two of them neither could be called`,
    command: (path: string, name: string) =>
      `it cannot come: /own:${name} calls your ${path}, and would never call this skill`,
    model: (path: string) => `you have a profile for this model already: ${path}`,
    retired: (id: string) =>
      `it cannot come: ${id} says of itself that it is retired, and no run follows such a profile`,
  },
  /** A copy among the person's own files that a hub has taken back, or one of their own with that name. */
  withdrawnCopy: (path: string, isThisOne: boolean) =>
    `! ${path}, among your own files, ${isThisOne ? "is one that" : "has the name of one that"} this hub has withdrawn. It stays until you remove ${path} from the folder of the harness.`,
  files: "Files:",
  itsWords: "What it says, in the words of whoever wrote it:",
  more: (folder: string) =>
    `There is more of it than fits here. Read the rest in ${folder} before you say yes.`,
  nothing: "Nothing was found. That is no proof that it is good: only known shapes are looked for.",
  concernsEnd: "None of this stops it, and none of it is a verdict. Read these places first.",
  goesTo: (to: string) => `A yes copies it to ${to}, among your own.`,
  noTrial: (name: string) =>
    `Nobody has judged it: no kit and no gate look at a text. A run reads it only when you call it: /own:${name}. Read it yourself first.`,
  unproven:
    "Nobody has judged it: no kit and no gate look at it, and it counts as unproven, whatever it says about itself. After a yes every run with this version of the model works with it, before what was measured here.",
  question: "Copy this one?",
  unchanged: "Nothing was copied.",
  nobody: "A person has to say yes at a terminal. Nothing was copied.",
  noRights: "NAME is a text. It has no rights, and its licence is the one of the index",
  same: (to: string) => `${to} is this very one already. Nothing was copied.`,
  different: (to: string) =>
    `${to} is there with another content, and nothing is written over what is yours. Move it away first, if you want this one. Nothing was copied.`,
  changed: "What lies there is not what you have read. Nothing was copied.",
  copied: (id: string, to: string, name: string) =>
    `${id} is copied to ${to}. A goal that begins with /own:${name} calls it. To take it away again, remove ${to} from the folder of the harness.`,
  profileCopied: (id: string, to: string) =>
    `${id} is copied to ${to}, and the next run with this model works with it. To take it away again, remove ${to} from the folder of the harness.`,
  addNext: (id: string) => `Copy it, after a question: ${run} plugin add PLACE ${id}`,
};

const EL: typeof EN = {
  skill: "δεξιότητα, μόνο κείμενο",
  profile: "προφίλ μοντέλου",
  asksFor: (tools) => `ζητά ${tools}. Μια δεξιότητα δεν παίρνει δικαίωμα από αυτό`,
  onlyByName: "την καλεί μόνο άνθρωπος, με το όνομά της",
  model: (id, version) => `για το μοντέλο ${id}, έκδοση ${version}`,
  state: {
    new: "δεν έχεις κάτι με αυτό το όνομα",
    same: "έχεις ήδη ακριβώς αυτό",
    different: "έχεις ΑΛΛΟ με αυτό το όνομα",
  },
  other: {
    kept: (id) =>
      `δεν μπορεί να μπει: το ${id} έρχεται μαζί με το πρόγραμμα και έχει αυτό το όνομα`,
    stored: (id) => `δεν μπορεί να μπει: το ${id} είναι στην αποθήκη σου και έχει αυτό το όνομα`,
    own: (path) =>
      `δεν μπορεί να μπει: το όνομα του δικού σου ${path} μετράει ως το ίδιο, και με δύο τέτοια δεν θα καλούσες κανένα`,
    command: (path, name) =>
      `δεν μπορεί να μπει: το /own:${name} καλεί το δικό σου ${path}, και δεν θα καλούσε ποτέ αυτή τη δεξιότητα`,
    model: (path) => `έχεις ήδη προφίλ για αυτό το μοντέλο: ${path}`,
    retired: (id) =>
      `δεν μπορεί να μπει: το ${id} λέει για τον εαυτό του ότι έχει αποσυρθεί, και καμία εκτέλεση δεν ακολουθεί τέτοιο προφίλ`,
  },
  withdrawnCopy: (path, isThisOne) =>
    `! Το ${path}, στα δικά σου αρχεία, ${isThisOne ? "είναι κάτι που" : "έχει το όνομα ενός που"} αυτή η συλλογή απέσυρε. Μένει ώσπου να σβήσεις το ${path} από τον φάκελο του προγράμματος.`,
  files: "Αρχεία:",
  itsWords: "Τι λέει, με τα λόγια αυτού που το έγραψε:",
  more: (folder) =>
    `Έχει κι άλλο, που δεν χωρά εδώ. Διάβασε τα υπόλοιπα στο ${folder} πριν πεις ναι.`,
  nothing:
    "Δεν βρέθηκε τίποτα. Αυτό δεν αποδεικνύει ότι είναι καλό: ο έλεγχος ξέρει μόνο γνωστά σχήματα.",
  concernsEnd:
    "Τίποτα από αυτά δεν το σταματά, και τίποτα δεν είναι απόφαση. Διάβασε πρώτα αυτά τα σημεία.",
  goesTo: (to) => `Με ένα ναι αντιγράφεται στο ${to}, μαζί με τα δικά σου.`,
  noTrial: (name) =>
    `Δεν το έχει κρίνει κανείς: ένα κείμενο δεν περνά από δοκιμές ούτε από την πύλη. Μια εκτέλεση το διαβάζει μόνο όταν το καλέσεις: /own:${name}. Διάβασέ το πρώτα.`,
  unproven:
    "Δεν το έχει κρίνει κανείς: δεν περνά από δοκιμές ούτε από την πύλη, και μετράει ως αναπόδεικτο, ό,τι και αν λέει για τον εαυτό του. Μετά το ναι το ακολουθεί κάθε εκτέλεση με αυτή την έκδοση του μοντέλου, πριν από όσα μετρήθηκαν εδώ.",
  question: "Να αντιγραφεί;",
  unchanged: "Δεν αντιγράφηκε τίποτα.",
  nobody: "Πρέπει να πει ναι ένας άνθρωπος σε τερματικό. Δεν αντιγράφηκε τίποτα.",
  noRights: "Το NAME είναι κείμενο. Δεν έχει δικαιώματα, και η άδειά του είναι αυτή του καταλόγου",
  same: (to) => `Το ${to} είναι ήδη ακριβώς αυτό. Δεν αντιγράφηκε τίποτα.`,
  different: (to) =>
    `Το ${to} υπάρχει με άλλο περιεχόμενο, και τίποτα δικό σου δεν αντικαθίσταται. Μετακίνησέ το πρώτα, αν θέλεις αυτό εδώ. Δεν αντιγράφηκε τίποτα.`,
  changed: "Αυτό που υπάρχει εκεί δεν είναι αυτό που διάβασες. Δεν αντιγράφηκε τίποτα.",
  copied: (id, to, name) =>
    `Το ${id} αντιγράφηκε στο ${to}. Το καλεί ένας στόχος που αρχίζει με /own:${name}. Για να φύγει, σβήσε το ${to} από τον φάκελο του προγράμματος.`,
  profileCopied: (id, to) =>
    `Το ${id} αντιγράφηκε στο ${to}, και το ακολουθεί η επόμενη εκτέλεση με αυτό το μοντέλο. Για να φύγει, σβήσε το ${to} από τον φάκελο του προγράμματος.`,
  addNext: (id) => `Αντίγραψέ το, μετά από ερώτηση: ${run} plugin add PLACE ${id}`,
};

export type TextWords = typeof EN;
export const textWords = (language: Language): TextWords => (language === "el" ? EL : EN);
