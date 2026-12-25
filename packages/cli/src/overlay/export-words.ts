/** What `overlay export` says, in both languages. What it finds has a name in the engine (`python/harness_evolve/overlay/export`), in English. */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;

const EN = {
  needsTo: `Say into which new folder: ${run} overlay export --all --to FOLDER`,
  needsWhat: `Name the changes that leave, as ${run} overlay shows them, or say --all. Not both.`,
  sign: "Under which name do your changes leave? It stands in every one of them, and everybody will read it. It does not have to be the one that git has here.",
  askName: "Name: ",
  askMail: "Mail address, also for everybody to read: ",
  nobodyToAsk: (option: string) =>
    `Nobody can be asked here with which name it leaves. Add ${option}: everybody will read it.`,
  stopped: "nothing was written",
  steps: {
    look: "1 of 2: looks at everything that would leave",
    "look again": "2 of 2: reads the folder from the disk and looks at it once more",
  } as Readonly<Record<string, string>>,
  isThere: (folder: string) => `The folder is there: ${folder}`,
  notSent: "Nothing was sent. You do that, when you want to.",
  changes: "changes",
  release: "on the release",
  signed: "signed, and everybody will read it",
  isOne:
    "They are one change in there: something was solved by hand in a merge, and one by one they would not give what you have here.",
  alreadyThere: (titles: string) => `The release has this already: ${titles}`,
  pictures: (names: string) =>
    `Look at these pictures yourself. What can be seen on them, nobody has read: ${names}`,
  letOut: "You let these out:",
  known: (count: number) =>
    `${count} ${count === 1 ? "name" : "names"} of your projects or notes stand in the public release too. Nobody looked for ${count === 1 ? "it" : "them"}.`,
  howToSend: "Put them into a clone of the project, on a branch of their own:",
  found: "This may not leave:",
  more: (count: number) => `… and ${count} more`,
  goOn: "Take it out of your changes. When a later commit has removed the line, it still leaves with the earlier one: that one has to be made anew too. Or export only the changes without it.",
  orLet: (list: string) =>
    `If something of it may leave, write that with your reason into ${list}, for example:`,
  reason: "why it may leave",
  kind: (said: string): string => said,
  ways: {
    percent: "written with %",
    html: "as signs of a web page",
    escapes: "written with \\",
    mail: "as in the header of a mail",
    base64: "in base64",
    hex: "in hexadecimal",
    unseen: "with signs that nobody sees",
    "look-alike": "with letters that look the same",
    "other-spelling": "in another spelling",
    "two-lines": "over two lines",
  } as Readonly<Record<string, string>>,
};

const KINDS: Readonly<Record<string, string>> = {
  "your full name": "το ονοματεπώνυμό σου",
  "your login name": "το όνομα του λογαριασμού σου σε αυτόν τον υπολογιστή",
  "your home folder name": "το όνομα του προσωπικού σου φακέλου",
  "your computer name": "το όνομα του υπολογιστή σου",
  "your mail address": "η διεύθυνση email σου",
  "your project name": "το όνομα ενός project σου",
  "your title of a note": "ο τίτλος μιας σημείωσής σου",
  "a word of your list": "μια λέξη από τη λίστα σου",
  "a secret that you have stored": "ένα μυστικό που έχεις αποθηκεύσει",
  "looks like a secret; remove it and revoke it":
    "μοιάζει με μυστικό. Βγάλε το, και ακύρωσέ το εκεί όπου ισχύει",
  "path inside a person's home folder": "διαδρομή μέσα σε προσωπικό φάκελο",
  "mail address outside the example domains": "διεύθυνση email",
  "phone number that could be real": "αριθμός τηλεφώνου που μπορεί να είναι αληθινός",
  "a file that stays at home": "είδος αρχείου που δεν φεύγει ποτέ",
  "the link leads out of the project": "ο σύνδεσμος οδηγεί έξω από το project",
  "where the picture was taken": "το μέρος όπου τραβήχτηκε η φωτογραφία",
};
/** Why nobody can read a file. */
const CLOSED: Readonly<Record<string, string>> = {
  "a 7z archive": "συμπιεσμένο αρχείο 7z",
  "a rar archive": "συμπιεσμένο αρχείο rar",
  "a zstd archive": "συμπιεσμένο αρχείο zstd",
  "an lz4 archive": "συμπιεσμένο αρχείο lz4",
  "a macOS package": "πακέτο εγκατάστασης του macOS",
  "a cab archive": "συμπιεσμένο αρχείο cab",
  "a compressed file of an old kind": "συμπιεσμένο αρχείο παλιού τύπου",
  "an lzip archive": "συμπιεσμένο αρχείο lzip",
  "a PDF": "αρχείο PDF",
  "an encrypted file": "κρυπτογραφημένο αρχείο",
  "a document of an old office program": "έγγραφο παλιού προγράμματος γραφείου",
  "something packed or encrypted": "κάτι συμπιεσμένο ή κρυπτογραφημένο",
  "too large": "πολύ μεγάλο",
  encrypted: "κρυπτογραφημένο",
};
const DAMAGED = /^it (?:is damaged|cannot be opened) \((\w+)\)$/;
const TOO_MANY = /^it holds more than (\d+) files$/;

function kindInGreek(said: string): string {
  for (const [before, where] of [
    ["in the name of the file: ", "στο όνομα του αρχείου: "],
    ["in the link: ", "στον σύνδεσμο: "],
  ] as const)
    if (said.startsWith(before)) return where + kindInGreek(said.slice(before.length));
  const known = KINDS[said];
  if (known !== undefined) return known;
  const why = whyClosed(said);
  return why === null ? said : `δεν μπορεί να διαβαστεί: ${why}`;
}

function whyClosed(said: string): string | null {
  const [, error] = DAMAGED.exec(said) ?? [];
  if (error !== undefined) return `είναι χαλασμένο (${error})`;
  const [, count] = TOO_MANY.exec(said) ?? [];
  if (count !== undefined) return `έχει μέσα πάνω από ${count} αρχεία`;
  if (said === "too many archives in each other") return "πολλά συμπιεσμένα το ένα μέσα στο άλλο";
  const what = said.startsWith("it is ") ? CLOSED[said.slice("it is ".length)] : undefined;
  return what === undefined ? null : `είναι ${what}`;
}

const EL: typeof EN = {
  needsTo: `Πες σε ποιον νέο φάκελο: ${run} overlay export --all --to FOLDER`,
  needsWhat: `Πες ποιες αλλαγές φεύγουν, όπως τις δείχνει το ${run} overlay, ή γράψε --all. Όχι και τα δύο.`,
  sign: "Με ποια στοιχεία φεύγουν οι αλλαγές σου; Γράφονται σε κάθε μία. Θα το βλέπουν όλοι. Δεν χρειάζεται να είναι αυτά που έχει το git εδώ.",
  askName: "Με ποιο όνομα: ",
  askMail: "Με ποια διεύθυνση email (κι αυτή τη βλέπουν όλοι): ",
  nobodyToAsk: (option: string) =>
    `Εδώ δεν μπορεί να ρωτηθεί κανείς με ποιο όνομα φεύγει. Πρόσθεσε ${option}: θα το βλέπουν όλοι.`,
  stopped: "δεν γράφτηκε τίποτα",
  steps: {
    look: "1 από 2: κοιτάζει όλα όσα θα έφευγαν",
    "look again": "2 από 2: διαβάζει τον φάκελο από τον δίσκο και τον κοιτάζει άλλη μία φορά",
  },
  isThere: (folder: string) => `Ο φάκελος είναι έτοιμος: ${folder}`,
  notSent: "Τίποτα δεν στάλθηκε. Αυτό το κάνεις εσύ, όποτε θέλεις.",
  changes: "οι αλλαγές",
  release: "η έκδοση που πατάνε",
  signed: "υπογραφή (θα τη βλέπουν όλοι)",
  isOne:
    "Εκεί είναι μία αλλαγή όλες μαζί: κάτι λύθηκε με το χέρι σε μια ένωση (merge), και μία μία δεν θα έδιναν αυτό που έχεις εδώ.",
  alreadyThere: (titles: string) => `Αυτά τα έχει ήδη η έκδοση: ${titles}`,
  pictures: (names: string) =>
    `Δες εσύ αυτές τις εικόνες. Το τι φαίνεται πάνω τους δεν το διάβασε κανείς: ${names}`,
  letOut: "Αυτά τα αφήνεις εσύ να φύγουν:",
  known: (count: number) =>
    count === 1
      ? "Ένα όνομα από τα project ή τις σημειώσεις σου υπάρχει και στη δημόσια έκδοση. Δεν το έψαξε κανείς."
      : `${count} ονόματα από τα project ή τις σημειώσεις σου υπάρχουν και στη δημόσια έκδοση. Δεν τα έψαξε κανείς.`,
  howToSend: "Βάλε τες σε ένα αντίγραφο (clone) του project, σε δικό τους κλαδί:",
  found: "Αυτά δεν επιτρέπεται να φύγουν:",
  more: (count: number) => `… και άλλα ${count}`,
  goOn: "Βγάλε τα από τις αλλαγές σου. Αν ένα νεότερο commit έσβησε τη γραμμή, αυτή φεύγει ακόμη με το παλιότερο commit: πρέπει να ξαναγίνει και εκείνο. Ή δώσε μόνο τις αλλαγές που δεν την έχουν.",
  orLet: (list: string) =>
    `Αν κάτι από αυτά μπορεί να φύγει, γράψε το μαζί με τον λόγο στο ${list}, για παράδειγμα:`,
  reason: "γιατί μπορεί να φύγει",
  kind: kindInGreek,
  ways: {
    percent: "γραμμένο με %",
    html: "με σημάδια ιστοσελίδας",
    escapes: "γραμμένο με \\",
    mail: "όπως στην επικεφαλίδα ενός email",
    base64: "σε base64",
    hex: "σε δεκαεξαδική μορφή",
    unseen: "με σημάδια που δεν φαίνονται",
    "look-alike": "με γράμματα που μοιάζουν ίδια",
    "other-spelling": "με άλλη ορθογραφία",
    "two-lines": "σε δύο γραμμές",
  },
};

export type ExportWords = typeof EN;

export const exportWords = (language: Language): ExportWords => (language === "el" ? EL : EN);
