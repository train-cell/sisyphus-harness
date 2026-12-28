/** What `plugin bundle` says, in both languages (plan §12 "Bundles", §16.5). */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;

const EN = {
  couldGo: "This could go into a bundle:",
  nothing: "You have no plugin in use, no skill and no profile of your own that could go.",
  sorts: { plugin: "plugin", skill: "skill", profile: "profile of a model" },
  cannotGo: (path: string, why: string) => `! ${path} cannot go: ${why}`,
  never:
    "Notes, conversations, learned rules and keys never go. Changes of the program itself have their own way: overlay export.",
  howTo: `Name what goes: ${run} plugin bundle NAME NAME --to FOLDER --license TEXT`,
  needsTo: `Say into which new folder: ${run} plugin bundle NAME --to FOLDER`,
  notThere: (id: string) =>
    `${id} is no plugin in use, no skill and no profile of yours. \`${run} plugin bundle\` lists them. Nothing was written.`,
  twice: (id: string) => `two of your parts have the name ${id}. Nothing was written.`,
  needsLicense: (id: string) =>
    `${id} is yours, so say under which licence it goes: --license TEXT, as SPDX writes it (MIT, Apache-2.0). Nothing was written.`,
  there: (folder: string) => `${folder} is there already. Say a new folder. Nothing was written.`,
  noParent: (folder: string) => `there is no folder ${folder}. Nothing was written.`,
  inHome: (folder: string) =>
    `${folder} lies in the folder of the harness. Say a folder outside of it. Nothing was written.`,
  damaged: (id: string) => `the files of ${id} in the store cannot be read. Nothing was written.`,
  notGood: (id: string, detail: string) =>
    `nobody could take ${id}: ${detail}. Nothing was written.`,
  model: (id: string, version: string) => `A profile for the model ${id}, version ${version}`,
  each: "Does this profile leave?",
  goes: "This would leave:",
  files: (count: number) => (count === 1 ? "1 file" : `${count} files`),
  looks: "Everything that would leave is searched for what is yours.",
  goOn: "Take it out of the part, or leave the part here. A plugin in use changes only with a new version of it.",
  letOut: (count: number) =>
    `${count} ${count === 1 ? "place" : "places"} in it you let out yourself, with a reason in your list.`,
  pictures: (names: string) =>
    `Look at these pictures and listen to these recordings yourself. Nobody has done that: ${names}`,
  write: "Write this folder?",
  unchanged: "Nothing was written.",
  nobody: "A person has to say yes at a terminal. Nothing was written.",
  isThere: (folder: string) => `The folder is there: ${folder}`,
  notSent:
    "Nothing was sent. Read it yourself before you give it to anybody. It becomes a repository with git init.",
  lookAt: "Whoever gets it looks at it first, and takes only what they choose:",
};

const EL: typeof EN = {
  couldGo: "Αυτά μπορούν να μπουν σε ένα πακέτο:",
  nothing: "Δεν έχεις πρόσθετο σε χρήση, δεξιότητα ή προφίλ δικό σου που να μπορεί να φύγει.",
  sorts: { plugin: "πρόσθετο", skill: "δεξιότητα", profile: "προφίλ μοντέλου" },
  cannotGo: (path, why) => `! Το ${path} δεν μπορεί να φύγει: ${why}`,
  never:
    "Σημειώσεις, συνομιλίες, κανόνες που μαθεύτηκαν και κλειδιά δεν φεύγουν ποτέ. Οι αλλαγές του ίδιου του προγράμματος έχουν δικό τους δρόμο: overlay export.",
  howTo: `Πες τι φεύγει: ${run} plugin bundle NAME NAME --to FOLDER --license TEXT`,
  needsTo: `Πες σε ποιον νέο φάκελο: ${run} plugin bundle NAME --to FOLDER`,
  notThere: (id) =>
    `Το ${id} δεν είναι πρόσθετο σε χρήση, ούτε δεξιότητα ή προφίλ δικό σου. Το \`${run} plugin bundle\` τα δείχνει. Δεν γράφτηκε τίποτα.`,
  twice: (id) => `Δύο δικά σου κομμάτια έχουν το όνομα ${id}. Δεν γράφτηκε τίποτα.`,
  needsLicense: (id) =>
    `Το ${id} είναι δικό σου, οπότε πες με ποια άδεια φεύγει: --license TEXT, όπως τη γράφει το SPDX (MIT, Apache-2.0). Δεν γράφτηκε τίποτα.`,
  there: (folder) => `Το ${folder} υπάρχει ήδη. Πες έναν νέο φάκελο. Δεν γράφτηκε τίποτα.`,
  noParent: (folder) => `Δεν υπάρχει φάκελος ${folder}. Δεν γράφτηκε τίποτα.`,
  inHome: (folder) =>
    `Το ${folder} είναι μέσα στον φάκελο του προγράμματος. Πες έναν φάκελο έξω από αυτόν. Δεν γράφτηκε τίποτα.`,
  damaged: (id) => `Τα αρχεία του ${id} στην αποθήκη δεν διαβάζονται. Δεν γράφτηκε τίποτα.`,
  notGood: (id, detail) =>
    `κανείς δεν θα μπορούσε να πάρει το ${id}: ${detail}. Δεν γράφτηκε τίποτα.`,
  model: (id, version) => `Προφίλ για το μοντέλο ${id}, έκδοση ${version}`,
  each: "Να φύγει αυτό το προφίλ;",
  goes: "Αυτά θα φύγουν:",
  files: (count) => (count === 1 ? "1 αρχείο" : `${count} αρχεία`),
  looks: "Ό,τι θα φύγει ελέγχεται για δικά σου στοιχεία.",
  goOn: "Βγάλε το από το κομμάτι, ή άφησε το κομμάτι εδώ. Ένα πρόσθετο σε χρήση αλλάζει μόνο με νέα έκδοσή του.",
  letOut: (count) =>
    `${count === 1 ? "1 σημείο το αφήνεις" : `${count} σημεία τα αφήνεις`} να φύγει εσύ, με αιτία στη λίστα σου.`,
  pictures: (names) =>
    `Δες αυτές τις εικόνες και άκουσε αυτές τις ηχογραφήσεις. Δεν το έχει κάνει κανείς: ${names}`,
  write: "Να γραφτεί αυτός ο φάκελος;",
  unchanged: "Δεν γράφτηκε τίποτα.",
  nobody: "Πρέπει να πει ναι ένας άνθρωπος σε τερματικό. Δεν γράφτηκε τίποτα.",
  isThere: (folder) => `Ο φάκελος είναι έτοιμος: ${folder}`,
  notSent:
    "Τίποτα δεν στάλθηκε. Διάβασέ τον πριν τον δώσεις σε κάποιον. Γίνεται repository με git init.",
  lookAt: "Όποιος τον πάρει τον κοιτάζει πρώτα, και παίρνει μόνο ό,τι διαλέξει:",
};

export type BundleWords = typeof EN;
export const bundleWords = (language: Language): BundleWords => (language === "el" ? EL : EN);
