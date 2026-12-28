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
  otherProfile: (path: string) => `you have a profile for this model already: ${path}`,
  files: "Files:",
  nothing: "Nothing was found. That is no proof that it is good: only known shapes are looked for.",
  concernsEnd: "None of this stops it, and none of it is a verdict. Read these places first.",
  goesTo: (to: string) => `A yes copies it to ${to}, among your own.`,
  noTrial:
    "No kit and no gate look at a text, and the model of every later run can read it. Read it yourself first.",
  unproven: "It counts as unproven here, whatever it says about itself.",
  question: "Copy this one?",
  unchanged: "Nothing was copied.",
  nobody: "A person has to say yes at a terminal. Nothing was copied.",
  noRights: "NAME is a text. It has no rights, and its licence is the one of the index",
  same: (to: string) => `${to} is this very one already. Nothing was copied.`,
  different: (to: string) =>
    `${to} is there with another content, and nothing is written over what is yours. Move it away first, if you want this one. Nothing was copied.`,
  kept: (id: string) => `${id} comes with the harness. Nothing was copied.`,
  inTheStore: (id: string) =>
    `${id} is the name of a part that you have in the store. Nothing was copied.`,
  changed: "What lies there is not what you have read. Nothing was copied.",
  copied: (id: string, to: string) =>
    `${id} is copied to ${to}, and the next run can use it. To take it away again, remove ${to} from the folder of the harness.`,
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
  otherProfile: (path) => `έχεις ήδη προφίλ για αυτό το μοντέλο: ${path}`,
  files: "Αρχεία:",
  nothing:
    "Δεν βρέθηκε τίποτα. Αυτό δεν αποδεικνύει ότι είναι καλό: ο έλεγχος ξέρει μόνο γνωστά σχήματα.",
  concernsEnd:
    "Τίποτα από αυτά δεν το σταματά, και τίποτα δεν είναι απόφαση. Διάβασε πρώτα αυτά τα σημεία.",
  goesTo: (to) => `Με ένα ναι αντιγράφεται στο ${to}, μαζί με τα δικά σου.`,
  noTrial:
    "Ένα κείμενο δεν περνά από δοκιμές ούτε από την πύλη, και το μοντέλο κάθε επόμενης εκτέλεσης μπορεί να το διαβάσει. Διάβασέ το πρώτα.",
  unproven: "Εδώ μετράει ως αναπόδεικτο, ό,τι και αν λέει το ίδιο για τον εαυτό του.",
  question: "Να αντιγραφεί;",
  unchanged: "Δεν αντιγράφηκε τίποτα.",
  nobody: "Πρέπει να πει ναι ένας άνθρωπος σε τερματικό. Δεν αντιγράφηκε τίποτα.",
  noRights: "Το NAME είναι κείμενο. Δεν έχει δικαιώματα, και η άδειά του είναι αυτή του καταλόγου",
  same: (to) => `Το ${to} είναι ήδη ακριβώς αυτό. Δεν αντιγράφηκε τίποτα.`,
  different: (to) =>
    `Το ${to} υπάρχει με άλλο περιεχόμενο, και τίποτα δικό σου δεν αντικαθίσταται. Μετακίνησέ το πρώτα, αν θέλεις αυτό εδώ. Δεν αντιγράφηκε τίποτα.`,
  kept: (id) => `Το ${id} έρχεται μαζί με το πρόγραμμα. Δεν αντιγράφηκε τίποτα.`,
  inTheStore: (id) =>
    `Το ${id} είναι το όνομα ενός κομματιού που έχεις στην αποθήκη. Δεν αντιγράφηκε τίποτα.`,
  changed: "Αυτό που υπάρχει εκεί δεν είναι αυτό που διάβασες. Δεν αντιγράφηκε τίποτα.",
  copied: (id, to) =>
    `Το ${id} αντιγράφηκε στο ${to}, και η επόμενη εκτέλεση μπορεί να το χρησιμοποιήσει. Για να φύγει, σβήσε το ${to} από τον φάκελο του προγράμματος.`,
  addNext: (id) => `Αντίγραψέ το, μετά από ερώτηση: ${run} plugin add PLACE ${id}`,
};

export type TextWords = typeof EN;
export const textWords = (language: Language): TextWords => (language === "el" ? EL : EN);
