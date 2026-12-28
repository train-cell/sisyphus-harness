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
    look: "1 of 3: looks at everything that would leave",
    write: "2 of 3: writes the folder",
    "look again": "3 of 3: reads the folder from the disk and looks at it once more",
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
    `Look at these pictures and listen to these recordings yourself. Nobody has done that: ${names}`,
  nobodyFinds:
    "No program finds these, so read everything yourself before you send it: a first name alone, a nickname, a name of fewer than five letters that does not stand in your list, people who stand in none of your notes, projects or lists, a street, the number of a bank account, of an identity card or of a tax office, a name written backwards, with spaces between its letters or in a secret writing (ROT13, UTF-7) or as a list of numbers, the private address of a computer in your home, and what can be seen on a picture or heard in a recording.",
  unreadable:
    "What cannot be read may have everything in it. Put it into your change as plain text, or without a password. If you have looked at it yourself and want it to leave, write it into your list.",
  letOut: "You let these out:",
  known: (count: number) =>
    `${count} ${count === 1 ? "name" : "names"} of your projects or notes stand in the public release too. Nobody looked for ${count === 1 ? "it" : "them"}.`,
  howToSend: "Put them into a clone of the project, on a branch of their own:",
  found: "This may not leave:",
  more: (count: number) => `… and ${count} more`,
  goOn: "Take it out of your changes. When a later commit has removed the line, it still leaves with the earlier one: that one has to be made anew too. Or export only the changes without it.",
  anew: (commits: string) =>
    `To make a commit anew, in the folder of the program: the first command opens a list. Write edit in the place of pick in the lines of ${commits}, and save. Git stops at each of them. Take it out of the file there, or out of the message in the window that the second command opens, and go on with the third:`,
  orLet: (list: string) =>
    `If something of it may leave, write that with your reason into ${list}. A star in the path stands for anything. For example:`,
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
    glued: "with something right beside it",
    tags: "with signs of a page or a document in it",
    domain: "as in the address of a site",
    misread: "saved with the letters of another alphabet",
    "two-lines": "over two lines",
  } as Readonly<Record<string, string>>,
};

const KINDS: Readonly<Record<string, string>> = {
  "your full name": "το ονοματεπώνυμό σου",
  "your login name": "το όνομα του λογαριασμού σου σε αυτόν τον υπολογιστή",
  "your home folder name": "το όνομα του προσωπικού σου φακέλου",
  "your computer name": "το όνομα του υπολογιστή σου",
  "your mail address": "η διεύθυνση email σου",
  "your mail domain": "το site της διεύθυνσης email σου",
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
  "it is written in too many ways":
    "δεν διαβάστηκε ολόκληρο: είναι γραμμένο με πάρα πολλούς τρόπους, τον έναν μέσα στον άλλον",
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
  "a film, a recording or a photo of a phone": "βίντεο, ηχογράφηση ή φωτογραφία κινητού",
  "a font of the kind WOFF2": "γραμματοσειρά του τύπου WOFF2",
  "a document of Pages, Numbers or Keynote": "έγγραφο του Pages, του Numbers ή του Keynote",
  "a table that packs its pieces": "πίνακας με συμπιεσμένα κομμάτια (Parquet, Avro, Arrow, HDF5)",
  "a repository of its own": "άλλο αποθετήριο του git (submodule)",
  "something packed or encrypted": "κάτι συμπιεσμένο ή κρυπτογραφημένο",
  "too large": "πολύ μεγάλο",
  encrypted: "κρυπτογραφημένο",
};
const DAMAGED = /^it (?:is damaged|cannot be opened) \((\w+)\)$/;
const TOO_MANY = /^it holds more than (\d+) files$/;

const IN_MESSAGE = /^in the message of the commit ([0-9a-f]+): (.+)$/;

function kindInGreek(said: string): string {
  for (const [before, where] of [
    ["in the name of the file: ", "στο όνομα του αρχείου: "],
    ["in the link: ", "στον σύνδεσμο: "],
    ["from before your changes: ", "από πριν από τις αλλαγές σου: "],
  ] as const)
    if (said.startsWith(before)) return where + kindInGreek(said.slice(before.length));
  const [, commit, rest] = IN_MESSAGE.exec(said) ?? [];
  if (rest !== undefined) return `στο μήνυμα του commit ${commit}: ${kindInGreek(rest)}`;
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
  if (said === "something packed stands in the middle of it")
    return "έχει κάτι συμπιεσμένο μέσα του";
  if (said === "it holds a file that its own list does not name")
    return "έχει μέσα ένα αρχείο που δεν το λέει ο δικός του κατάλογος";
  if (said === "this Python cannot read a database in memory")
    return "αυτή η Python δεν μπορεί να διαβάσει βάση δεδομένων από τη μνήμη";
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
    look: "1 από 3: κοιτάζει όλα όσα θα έφευγαν",
    write: "2 από 3: γράφει τον φάκελο",
    "look again": "3 από 3: διαβάζει τον φάκελο από τον δίσκο και τον κοιτάζει άλλη μία φορά",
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
    `Δες και άκουσε εσύ αυτές τις εικόνες και τις ηχογραφήσεις. Δεν το έκανε κανείς: ${names}`,
  nobodyFinds:
    "Αυτά δεν τα βρίσκει κανένα πρόγραμμα, οπότε διάβασέ τα όλα εσύ πριν τα στείλεις: ένα μικρό όνομα μόνο του, ένα παρατσούκλι, ένα όνομα με λιγότερα από πέντε γράμματα που δεν είναι στη λίστα σου, ανθρώπους που δεν υπάρχουν σε σημειώσεις, project ή λίστα σου, μια διεύθυνση σπιτιού, έναν αριθμό λογαριασμού, ταυτότητας, ΑΦΜ ή ΑΜΚΑ, ένα όνομα γραμμένο ανάποδα, με κενά ανάμεσα στα γράμματα ή σε κρυφή γραφή (ROT13, UTF-7) ή ως λίστα αριθμών, την ιδιωτική διεύθυνση ενός υπολογιστή στο σπίτι σου, και ό,τι φαίνεται σε μια εικόνα ή ακούγεται σε μια ηχογράφηση.",
  unreadable:
    "Ό,τι δεν διαβάζεται μπορεί να έχει μέσα τα πάντα. Βάλε το στην αλλαγή σου ως απλό κείμενο ή χωρίς κωδικό. Αν το κοίταξες ο ίδιος και θέλεις να φύγει, γράψε το στη λίστα σου.",
  letOut: "Αυτά τα αφήνεις εσύ να φύγουν:",
  known: (count: number) =>
    count === 1
      ? "Ένα όνομα από τα project ή τις σημειώσεις σου υπάρχει και στη δημόσια έκδοση. Δεν το έψαξε κανείς."
      : `${count} ονόματα από τα project ή τις σημειώσεις σου υπάρχουν και στη δημόσια έκδοση. Δεν τα έψαξε κανείς.`,
  howToSend: "Βάλε τες σε ένα αντίγραφο (clone) του project, σε δικό τους κλαδί:",
  found: "Αυτά δεν επιτρέπεται να φύγουν:",
  more: (count: number) => `… και άλλα ${count}`,
  goOn: "Βγάλε τα από τις αλλαγές σου. Αν ένα νεότερο commit έσβησε τη γραμμή, αυτή φεύγει ακόμη με το παλιότερο commit: πρέπει να ξαναγίνει και εκείνο. Ή δώσε μόνο τις αλλαγές που δεν την έχουν.",
  anew: (commits: string) =>
    `Για να ξαναγίνει ένα commit, στον φάκελο του προγράμματος: η πρώτη εντολή ανοίγει μια λίστα. Γράψε edit στη θέση του pick στις γραμμές των ${commits} και αποθήκευσε. Το git σταματά σε καθένα. Βγάλε το εκεί από το αρχείο, ή από το μήνυμα στο παράθυρο που ανοίγει η δεύτερη εντολή, και συνέχισε με την τρίτη:`,
  orLet: (list: string) =>
    `Αν κάτι από αυτά μπορεί να φύγει, γράψε το μαζί με τον λόγο στο ${list}. Ένα αστεράκι στο path σημαίνει οτιδήποτε. Για παράδειγμα:`,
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
    glued: "κολλημένο με κάτι άλλο",
    tags: "με σημάδια σελίδας ή εγγράφου μέσα του",
    domain: "όπως στη διεύθυνση ενός site",
    misread: "αποθηκευμένο με λάθος κωδικοποίηση",
    "two-lines": "σε δύο γραμμές",
  },
};

export type ExportWords = typeof EN;

export const exportWords = (language: Language): ExportWords => (language === "el" ? EL : EN);
