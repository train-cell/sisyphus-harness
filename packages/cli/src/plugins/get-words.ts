/** What `plugin get`, `plugin updates` and `plugin update` say, in both languages (plan §12, §16.5). */
import type { Step } from "@harness/organ-sdk/hub";
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import type { Address, Why } from "./fetch.ts";

const run = BRAND.command;

const EN = {
  noAddress: `This is no address that may be asked. It can be https://HOST/PATH, ssh://USER@HOST/PATH or USER@HOST:PATH, without a password, a blank or a question mark in it. For a folder on this computer: ${run} plugin add FOLDER. Nothing was fetched.`,
  wrongAt:
    "--at takes the name of a tag or the whole number of a commit, with its 40 or 64 signs. Nothing was fetched.",
  aroundProxy: (host: string) =>
    `config/network.json names a proxy, and ssh would go around it to ${host}. Take the address with https. Nothing was fetched.`,
  isThere: (folder: string) =>
    `${folder} is there already. --to takes a folder that is not there yet. Nothing was fetched.`,
  asks: ({ text, host }: Address, at: string | null) =>
    [
      `git on this computer will ask ${host} for ${at === null ? "the newest commit" : at} of`,
      `  ${text}`,
      `${host} sees the address of this computer, and with ssh also who you are there. Nothing else leaves, and nothing of what comes will run.`,
    ].join("\n"),
  question: "Fetch it?",
  unchanged: "nothing was fetched",
  nobody:
    "nobody can be asked here: only you can say yes to an address, at a terminal. Nothing was fetched",
  got: (files: number, commit: string) =>
    `${files === 1 ? "one file" : `${files} files`} of commit ${commit}`,
  others: (names: string) =>
    `It points to other repositories, and nobody has asked for them. These folders are empty: ${names}`,
  keptIn: (folder: string) =>
    `The files are in ${folder}. Look at them with: ${run} plugin look ${folder}`,
  chooseIn: (address: string) => `Add one of them: ${run} plugin get ${address} NAME`,
  why: {
    said_no: (host: string, detail: string) => `${host} gave nothing. git says: ${detail}`,
    wants_password: (host: string) =>
      `${host} says that nobody may have it without signing in, or that it is not there. A password is never asked for: for a place that is not open to all, take its ssh address, with a key that your ssh agent has`,
    unknown_host: (host: string) =>
      `ssh does not know ${host} yet, so it could be another computer. Connect to it once by hand (ssh ${host}), compare what it shows, and try again`,
    moved: (host: string) =>
      `${host} sends you on to another address, and your yes was for this one. Give the address that it means. Often only .git is missing at its end`,
    no_such: (host: string, at: string) =>
      `${host} has no ${at} there, or does not give it out. Name a tag, or a whole commit that a branch or a tag stands on`,
    too_long: (host: string) => `${host} took too long, so it was ended`,
    too_much: (_host: string, _detail: string, most: string) =>
      `there is more in it than a place with plugins needs (${most}), so it was not taken`,
    wrong_names: (_host: string, detail: string) =>
      `its names cannot lie in a folder here as they lie there: ${detail}`,
  } satisfies Record<Why, (host: string, detail: string, most: string) => string>,
  nothingKept: "Nothing is stored.",
  most: (mebibytes: number, files: number) => `${mebibytes} MiB, ${files} files`,

  noneFromThere: `No plugin that is in use here came from an address. ${run} plugin get ADDRESS brings one.`,
  asking: (host: string) => `asking ${host} …`,
  same: (id: string, version: string) => `${id} ${version}: nothing is new there`,
  otherCommit: (id: string, version: string) =>
    `${id} ${version}: the place has gone on, and this plugin has not changed`,
  step: (id: string, step: Exclude<Step, "same">, was: string, is: string) =>
    ({
      newer: `${id} ${was}: ${is} is there`,
      older: `${id} ${was}: only ${is} is there, which is OLDER`,
      other_files: `${id} ${was}: the same number is there with OTHER FILES or other words`,
    })[step],
  gone: (id: string, version: string, why: string) =>
    `${id} ${version}: it cannot be taken from there any more (${why})`,
  withdrawn: (id: string, version: string, why: string) =>
    `! ${id} ${version}: this hub has WITHDRAWN the version that you use. It says why: ${why}`,
  failed: (id: string, why: string) => `✗ ${id}: ${why}`,
  updateNext: `See what is different, and decide: ${run} plugin update NAME`,

  notFromThere: (id: string) =>
    `${id} did not come from an address, so nobody knows where to look. Add a new version with ${run} plugin add FOLDER, or with ${run} plugin get ADDRESS. Nothing was fetched.`,
  notInUse: (id: string) =>
    `No plugin ${id} is in use here. ${run} plugins shows what there is. Nothing was fetched.`,
  otherName: (is: string, wanted: string) =>
    `What lies there now has the ID ${is} and not ${wanted}, so it is another plugin. Nothing is stored.`,
  nothingNew: (id: string, commit: string) =>
    `${id} is as it lies there: commit ${commit}. Nothing is stored.`,

  changedHead: (was: string) => `What is different from ${was}, which is in use:`,
  how: { new: "+", gone: "-", other: "*" },
  files: "files:",
  tools: "tools:",
  words: "words that a model reads:",
  rights: "rights:",
  purpose: "its purpose",
  toolWords: (name: string) => `what ${name} does`,
  argumentsChanged: "it takes other arguments",
  writesNow: "it said that it only reads, and does NOT say so any more",
  was: (text: string) => `was: ${text}`,
  is: (text: string) => `is:  ${text}`,
  lines: (path: string, more: number, less: number) =>
    `${path}: ${more} ${more === 1 ? "line" : "lines"} more, ${less} less`,
  sameRights: "the same as before",
  notGiven: (names: string) =>
    `It asks for rights that the version in use does not have, and gets none of them by an update: ${names}. With --rights you say yourself what it may do.`,
  wayBack: (id: string) =>
    `Until the new version has won its trial, ${id} works as before. The version of today stays in the store, and \`${run} undo last\` brings it back after a change.`,
  moreOf: (count: number) => `and ${count} more`,
};

const EL: typeof EN = {
  noAddress: `Αυτό δεν είναι διεύθυνση που μπορεί να ρωτηθεί. Γράφεται https://HOST/PATH, ssh://USER@HOST/PATH ή USER@HOST:PATH, χωρίς κωδικό, κενό ή ερωτηματικό μέσα. Για φάκελο αυτού του υπολογιστή: ${run} plugin add FOLDER. Δεν κατέβηκε τίποτα.`,
  wrongAt:
    "Το --at παίρνει το όνομα ενός tag ή ολόκληρο τον αριθμό ενός commit, με τα 40 ή 64 σύμβολά του. Δεν κατέβηκε τίποτα.",
  aroundProxy: (host) =>
    `Το config/network.json ορίζει proxy, και το ssh θα τον παρέκαμπτε για να φτάσει στο ${host}. Δώσε τη διεύθυνση με https. Δεν κατέβηκε τίποτα.`,
  isThere: (folder) =>
    `Το ${folder} υπάρχει ήδη. Το --to παίρνει φάκελο που δεν υπάρχει ακόμα. Δεν κατέβηκε τίποτα.`,
  asks: ({ text, host }, at) =>
    [
      `Το git αυτού του υπολογιστή θα ζητήσει από το ${host} ${at === null ? "το νεότερο commit" : `το ${at}`} του`,
      `  ${text}`,
      `Το ${host} βλέπει τη διεύθυνση αυτού του υπολογιστή, και με ssh και ποιος είσαι εκεί. Δεν φεύγει τίποτα άλλο, και δεν θα τρέξει τίποτα από όσα έρθουν.`,
    ].join("\n"),
  question: "Να κατέβει;",
  unchanged: "δεν κατέβηκε τίποτα",
  nobody:
    "εδώ δεν μπορεί να ρωτηθεί κανείς. Σε μια διεύθυνση λες ναι μόνο εσύ, σε τερματικό. Δεν κατέβηκε τίποτα",
  got: (files, commit) =>
    `${files === 1 ? "ένα αρχείο" : `${files} αρχεία`} από το commit ${commit}`,
  others: (names) =>
    `Δείχνει σε άλλα repositories, που δεν τα ζήτησε κανείς. Αυτοί οι φάκελοι είναι άδειοι: ${names}`,
  keptIn: (folder) => `Τα αρχεία είναι στο ${folder}. Δες τα με: ${run} plugin look ${folder}`,
  chooseIn: (address) => `Πρόσθεσε ένα από αυτά: ${run} plugin get ${address} NAME`,
  why: {
    said_no: (host, detail) => `Το ${host} δεν έδωσε τίποτα. Το git λέει: ${detail}`,
    wants_password: (host) =>
      `Το ${host} λέει ότι θέλει σύνδεση με λογαριασμό, ή ότι αυτό δεν υπάρχει. Κωδικός δεν ζητιέται ποτέ: για κάτι που δεν είναι ανοιχτό σε όλους, δώσε τη διεύθυνση με ssh, με κλειδί που έχει ο ssh agent σου`,
    unknown_host: (host) =>
      `Το ssh δεν ξέρει ακόμα το ${host}, οπότε θα μπορούσε να είναι άλλος υπολογιστής. Συνδέσου μία φορά με το χέρι (ssh ${host}), σύγκρινε αυτό που δείχνει και δοκίμασε ξανά`,
    moved: (host) =>
      `Το ${host} σε στέλνει σε άλλη διεύθυνση, και το ναι σου ήταν για αυτή. Δώσε τη διεύθυνση που εννοεί. Συχνά λείπει μόνο το .git στο τέλος`,
    no_such: (host, at) =>
      `Το ${host} δεν έχει εκεί το ${at}, ή δεν το δίνει. Δώσε ένα tag, ή ολόκληρο ένα commit όπου στέκεται ένα branch ή ένα tag`,
    too_long: (host) => `Το ${host} άργησε πολύ, και σταμάτησε`,
    too_much: (_host, _detail, most) =>
      `έχει περισσότερα από όσα χρειάζεται μια θέση με πρόσθετα (${most}), και δεν πάρθηκε`,
    wrong_names: (_host, detail) =>
      `τα ονόματά του δεν μπορούν να μπουν σε φάκελο εδώ όπως είναι εκεί: ${detail}`,
  },
  nothingKept: "Δεν αποθηκεύτηκε τίποτα.",
  most: (mebibytes, files) => `${mebibytes} MiB, ${files} αρχεία`,

  noneFromThere: `Κανένα πρόσθετο που είναι σε χρήση εδώ δεν ήρθε από διεύθυνση. Φέρνει ένα το ${run} plugin get ADDRESS.`,
  asking: (host) => `ρωτώ το ${host} …`,
  same: (id, version) => `${id} ${version}: δεν υπάρχει εκεί κάτι νέο`,
  otherCommit: (id, version) =>
    `${id} ${version}: άλλαξαν άλλα πράγματα εκεί, και αυτό το πρόσθετο έμεινε ίδιο`,
  step: (id, step, was, is) =>
    ({
      newer: `${id} ${was}: υπάρχει η ${is}`,
      older: `${id} ${was}: υπάρχει μόνο η ${is}, που είναι ΠΑΛΙΟΤΕΡΗ`,
      other_files: `${id} ${was}: υπάρχει ο ίδιος αριθμός με ΑΛΛΑ ΑΡΧΕΙΑ ή άλλα λόγια`,
    })[step],
  gone: (id, version, why) => `${id} ${version}: δεν μπορεί πια να έρθει από εκεί (${why})`,
  withdrawn: (id, version, why) =>
    `! ${id} ${version}: αυτή η συλλογή ΑΠΕΣΥΡΕ την έκδοση που έχεις. Λέει γιατί: ${why}`,
  failed: (id, why) => `✗ ${id}: ${why}`,
  updateNext: `Δες τι αλλάζει και αποφάσισε: ${run} plugin update NAME`,

  notFromThere: (id) =>
    `Το ${id} δεν ήρθε από διεύθυνση, οπότε δεν είναι γνωστό πού να ψάξει κανείς. Νέα έκδοση μπαίνει με ${run} plugin add FOLDER ή με ${run} plugin get ADDRESS. Δεν κατέβηκε τίποτα.`,
  notInUse: (id) =>
    `Δεν υπάρχει πρόσθετο ${id} σε χρήση εδώ. Το ${run} plugins δείχνει τι υπάρχει. Δεν κατέβηκε τίποτα.`,
  otherName: (is, wanted) =>
    `Αυτό που είναι εκεί τώρα έχει όνομα ${is} και όχι ${wanted}, άρα είναι άλλο πρόσθετο. Δεν αποθηκεύτηκε τίποτα.`,
  nothingNew: (id, commit) =>
    `Το ${id} είναι όπως βρίσκεται εκεί: commit ${commit}. Δεν αποθηκεύτηκε τίποτα.`,

  changedHead: (was) => `Τι αλλάζει από την ${was}, που είναι σε χρήση:`,
  how: { new: "+", gone: "-", other: "*" },
  files: "αρχεία:",
  tools: "εργαλεία:",
  words: "λόγια που διαβάζει ένα μοντέλο:",
  rights: "δικαιώματα:",
  purpose: "τι λέει ότι κάνει",
  toolWords: (name) => `τι κάνει το ${name}`,
  argumentsChanged: "παίρνει άλλα ορίσματα",
  writesNow: "έλεγε ότι μόνο διαβάζει, και ΔΕΝ το λέει πια",
  was: (text) => `ήταν:  ${text}`,
  is: (text) => `είναι: ${text}`,
  lines: (path, more, less) =>
    `${path}: ${more} ${more === 1 ? "γραμμή" : "γραμμές"} παραπάνω, ${less} λιγότερες`,
  sameRights: "τα ίδια με πριν",
  notGiven: (names) =>
    `Ζητά δικαιώματα που η έκδοση σε χρήση δεν έχει, και με μια ενημέρωση δεν παίρνει κανένα από αυτά: ${names}. Με --rights λες εσύ τι θα επιτρέπεται.`,
  wayBack: (id) =>
    `Ώσπου η νέα έκδοση να κερδίσει τη δοκιμή της, το ${id} δουλεύει όπως πριν. Η σημερινή έκδοση μένει αποθηκευμένη, και μετά από μια αλλαγή τη φέρνει πίσω το \`${run} undo last\`.`,
  moreOf: (count) => `και άλλα ${count}`,
};

export type GetWords = typeof EN;

export const getWords = (language: Language): GetWords => (language === "el" ? EL : EN);
