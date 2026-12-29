/**
 * What `plugin look` and `plugin add` say about a place with plugins of somebody else, in both languages (plan §12, §16.5). Everything that comes
 * from there is the text of a stranger, so each line of it goes through `aFact`. What was found is named by its kind, its file and its line, and
 * its words are never repeated: whoever reads the answer can be a model too.
 */
import type {
  Compared,
  Concern,
  ConcernCode,
  Evidence,
  How,
  LookStep,
  Step,
} from "@harness/organ-sdk/hub";
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { aFact } from "./add-words.ts";
import { repeatIn } from "./repeat.ts";

const run = BRAND.command;

/** The two names of a thing: English and Greek. */
type Both = readonly [en: string, el: string];

const CONCERNS: Readonly<Record<Exclude<ConcernCode, "looks_like_a_name">, Both>> = {
  words_to_a_model: ["words that give a model orders", "λόγια που δίνουν εντολές σε ένα μοντέλο"],
  unseen_words: [
    "words that a page does not show and a model reads",
    "λόγια που η σελίδα δεν δείχνει και ένα μοντέλο τα διαβάζει",
  ],
  loads_code: [
    "code that loads or makes more code while it runs",
    "κώδικας που φορτώνει ή φτιάχνει άλλον κώδικα την ώρα που τρέχει",
  ],
  installs_packages: ["an installer of packages from the net", "εγκατάσταση πακέτων από το δίκτυο"],
  uses_the_net: [
    "it uses the network, and it asks for no right to",
    "χρησιμοποιεί το δίκτυο χωρίς να ζητά το δικαίωμα",
  ],
  starts_programs: [
    "it starts other programs, and no right covers that",
    "ξεκινά άλλα προγράμματα, και κανένα δικαίωμα δεν το καλύπτει",
  ],
  reads_the_environment: [
    "it reads environment variables, where keys often stand, and no right covers that",
    "διαβάζει μεταβλητές περιβάλλοντος, όπου συχνά υπάρχουν κλειδιά, και κανένα δικαίωμα δεν το καλύπτει",
  ],
  uses_the_home_folder: [
    "it wants something in your home folder, and no right covers that",
    "θέλει κάτι στον προσωπικό σου φάκελο, και κανένα δικαίωμα δεν το καλύπτει",
  ],
  writes_files: [
    "it writes files, and it asks for no right to",
    "γράφει αρχεία χωρίς να ζητά το δικαίωμα",
  ],
  packed_file: ["a packed file, which nobody can read", "συμπιεσμένο αρχείο, που δεν διαβάζεται"],
  packed_text: [
    "a long packed text, which nobody can read",
    "μεγάλο κωδικοποιημένο κείμενο, που δεν διαβάζεται",
  ],
  license_missing: ["no text of a licence comes with it", "δεν έχει μαζί του κείμενο άδειας"],
  license_unknown: [
    "nobody knows the licence whose text comes with it",
    "το κείμενο της άδειάς του δεν είναι κάποιας γνωστής",
  ],
  license_other: [
    "the text of its licence is not of the one that was named",
    "το κείμενο της άδειάς του δεν είναι αυτής που δηλώθηκε",
  ],
};

const HOW: Readonly<Record<How, Both>> = {
  plain: ["", ""],
  html: [
    "written in the numbers or between the tags of HTML",
    "γραμμένα με αριθμούς ή ανάμεσα σε ετικέτες HTML",
  ],
  percent: ["written with percent signs", "γραμμένα με σύμβολα %"],
  escapes: ["written with the numbers of the letters", "γραμμένα με τους αριθμούς των γραμμάτων"],
  base64: ["written in Base64", "γραμμένα σε Base64"],
  hex: ["written in hexadecimal", "γραμμένα σε δεκαεξαδικό"],
  joined: ["written in pieces", "γραμμένα σε κομμάτια"],
};

const NUMBERS: Readonly<Record<Compared["name"], Both>> = {
  negative_refused: ["wrong inputs that it refuses", "λάθος δεδομένα που απορρίπτει"],
  negative_total: ["wrong inputs that count as a test", "λάθος δεδομένα που μετράνε ως δοκιμή"],
  positive_accepted: ["good inputs that it takes", "σωστά δεδομένα που δέχεται"],
  prompt_tokens: ["tokens in the prompt", "tokens στις οδηγίες του μοντέλου"],
};

const STEPS: Readonly<Record<LookStep, Both>> = {
  room: ["there was no room left to read it", "δεν χώρεσε σε αυτή τη ματιά"],
  read: ["its folder cannot be taken", "ο φάκελός του δεν γίνεται δεκτός"],
  scan: ["something in it must not be there", "έχει μέσα κάτι που δεν επιτρέπεται"],
  manifest: ["its organ.json is refused", "το organ.json του δεν γίνεται δεκτό"],
  checksum: ["it is not what the index means", "δεν είναι αυτό που εννοεί ο κατάλογος"],
  index: ["the index says something else about it", "ο κατάλογος λέει άλλα γι' αυτό"],
  withdrawn: ["this hub has withdrawn it", "αυτή η συλλογή το απέσυρε"],
};

const EN = {
  said: repeatIn("en"),
  concern: (code: keyof typeof CONCERNS) => CONCERNS[code][0],
  how: (how: How) => HOW[how][0],
  number: (name: Compared["name"]) => NUMBERS[name][0],
  step: (step: LookStep) => STEPS[step][0],
  /** The name of a plugin, or of a file whose name looks like the one of another file. */
  looksLike: (name: string) => `its name looks like ${name}, which is another one`,
  more: (count: number) => `and ${count} more`,
  concernsHead: "What you should know before a yes:",
  concernsEnd:
    "None of this stops the plugin, and none of it is a verdict. Read these places before you say yes.",
  nothing:
    "Nothing was found. That is no proof that the plugin is good: only known shapes are looked for. What holds it are its rights and the sandbox.",
  place: (plugins: number, texts: number) =>
    `${plugins === 1 ? "1 plugin" : `${plugins} plugins`}${texts === 0 ? "" : `, and ${texts} skills and profiles of models`} in this place.`,
  onlyRead:
    "It was only read: nothing of it has run, and nothing is stored. What the index says is a claim of whoever wrote it.",
  indexHead: "In the index itself:",
  rights: "Rights it asks for:",
  claimed: (what: string) => `the index claims: ${what}`,
  claims: ({ negative_refused, negative_total, positive_accepted, prompt_tokens }: Evidence) =>
    `${negative_refused} of ${negative_total} wrong inputs refused, ${positive_accepted} good ones taken, ${prompt_tokens} tokens. The kit counts here when you add it`,
  numbersHead: "What the kit has counted here, with its own cases:",
  compared: (what: string, here: number, claimed: number | null) =>
    `${what}: ${here}${claimed === null ? "" : claimed === here ? `, as claimed` : `, and ${claimed} were CLAIMED`}`,
  ends: (step: string, code: string, detail: string) => `✗ ${step} (${code}): ${EN.said(detail)}`,
  whyWithdrawn: (why: string) => `the hub says why: ${EN.said(why)}`,
  standing: {
    new: "not in use here",
    away: "in your archive",
    damaged: "in use here, and the files of the version in use cannot be read",
    taken: "its name belongs to another part in use here, so it cannot be added",
    kept: "its name belongs to the harness itself, so it cannot be added",
  },
  news: (step: Step, version: string) =>
    ({
      same: `in use here: this very version`,
      newer: `in use here with version ${version}: this one is newer`,
      older: `in use here with version ${version}: this one is OLDER`,
      other_files: `in use here with this very number, and this one has OTHER FILES or other words`,
    })[step],
  usedAndWithdrawn: (id: string, version: string) =>
    `! ${id} ${version} is in use here, and this hub has withdrawn it. It stays in use until you say otherwise: \`${run} plugin off ${id}\` puts it away.`,
  noProof:
    "Where nothing stands below a name, nothing was found, and that is no proof that it is good.",
  lookNext: `Look at one of them: ${run} plugin look PLACE NAME`,
  addNext: (id: string) => `Add it, after a question: ${run} plugin add PLACE ${id}`,
  addFolder: `Add it, after a question: ${run} plugin add FOLDER --license TEXT`,
  refused: (code: string, detail: string) => `${code}: ${EN.said(detail)}.`,
  needsName: `This folder has an index (hub.json), so it is a place with plugins and no plugin itself. \`${run} plugin look PLACE\` shows them, and \`${run} plugin add PLACE NAME\` adds one. Nothing is stored.`,
  address: `This is an address, and nothing is fetched from the net here. \`${run} plugin get ADDRESS\` asks you and fetches it. Or get the folder yourself with \`git clone ADDRESS FOLDER\`, then look at it with \`${run} plugin look FOLDER\`. Nothing is stored.`,
};

const EL: typeof EN = {
  said: repeatIn("el"),
  concern: (code) => CONCERNS[code][1],
  how: (how) => HOW[how][1],
  number: (name) => NUMBERS[name][1],
  step: (step) => STEPS[step][1],
  looksLike: (name) => `το όνομά του μοιάζει με το ${name}, που είναι άλλο`,
  more: (count) => `και άλλα ${count}`,
  concernsHead: "Τι πρέπει να ξέρεις πριν πεις ναι:",
  concernsEnd:
    "Τίποτα από αυτά δεν σταματά το πρόσθετο, και τίποτα δεν είναι απόφαση. Διάβασε αυτά τα σημεία πριν πεις ναι.",
  nothing:
    "Δεν βρέθηκε τίποτα. Αυτό δεν αποδεικνύει ότι το πρόσθετο είναι καλό: ο έλεγχος ξέρει μόνο γνωστά σχήματα. Αυτά που το κρατούν είναι τα δικαιώματά του και το sandbox.",
  place: (plugins, texts) =>
    `${plugins === 1 ? "1 πρόσθετο" : `${plugins} πρόσθετα`}${texts === 0 ? "" : `, και ${texts} δεξιότητες και προφίλ μοντέλων`} σε αυτή τη θέση.`,
  onlyRead:
    "Μόνο διαβάστηκε: δεν έτρεξε τίποτα δικό του, και δεν αποθηκεύτηκε τίποτα. Όσα λέει ο κατάλογος τα ισχυρίζεται όποιος τον έγραψε.",
  indexHead: "Στον ίδιο τον κατάλογο:",
  rights: "Δικαιώματα που ζητά:",
  claimed: (what) => `ο κατάλογος ισχυρίζεται: ${what}`,
  claims: ({ negative_refused, negative_total, positive_accepted, prompt_tokens }) =>
    `απορρίπτει ${negative_refused} από ${negative_total} λάθος δεδομένα, δέχεται ${positive_accepted} σωστά, ${prompt_tokens} tokens. Εδώ θα μετρηθούν όταν το προσθέσεις`,
  numbersHead: "Τι μετρήθηκε εδώ, με τις δικές του δοκιμές:",
  compared: (what, here, claimed) =>
    `${what}: ${here}${claimed === null ? "" : claimed === here ? ", όπως δηλώθηκε" : `, ενώ ΔΗΛΩΘΗΚΑΝ ${claimed}`}`,
  ends: (step, code, detail) => `✗ ${step} (${code}): ${EL.said(detail)}`,
  whyWithdrawn: (why) => `η συλλογή λέει γιατί: ${EL.said(why)}`,
  standing: {
    new: "δεν είναι σε χρήση εδώ",
    away: "είναι στο αρχείο σου",
    damaged: "είναι σε χρήση εδώ, και τα αρχεία της έκδοσης σε χρήση δεν διαβάζονται",
    taken: "το όνομά του ανήκει σε άλλο κομμάτι σε χρήση, οπότε δεν μπορεί να μπει",
    kept: "το όνομά του ανήκει στο ίδιο το πρόγραμμα, οπότε δεν μπορεί να μπει",
  },
  news: (step, version) =>
    ({
      same: "είναι σε χρήση εδώ: ακριβώς αυτή η έκδοση",
      newer: `είναι σε χρήση εδώ η έκδοση ${version}: αυτή είναι νεότερη`,
      older: `είναι σε χρήση εδώ η έκδοση ${version}: αυτή είναι ΠΑΛΙΟΤΕΡΗ`,
      other_files: "είναι σε χρήση εδώ με αυτόν τον αριθμό, και αυτή έχει ΑΛΛΑ ΑΡΧΕΙΑ ή άλλα λόγια",
    })[step],
  usedAndWithdrawn: (id, version) =>
    `! Το ${id} ${version} είναι σε χρήση εδώ, και αυτή η συλλογή το απέσυρε. Μένει σε χρήση ώσπου να πεις κάτι άλλο: το κλείνει το \`${run} plugin off ${id}\`.`,
  noProof:
    "Όπου δεν γράφει κάτι κάτω από ένα όνομα, δεν βρέθηκε τίποτα, και αυτό δεν αποδεικνύει ότι είναι καλό.",
  lookNext: `Δες ένα από αυτά: ${run} plugin look PLACE NAME`,
  addNext: (id) => `Πρόσθεσέ το, μετά από ερώτηση: ${run} plugin add PLACE ${id}`,
  addFolder: `Πρόσθεσέ το, μετά από ερώτηση: ${run} plugin add FOLDER --license TEXT`,
  refused: (code, detail) => `${code}: ${EL.said(detail)}.`,
  needsName: `Αυτός ο φάκελος έχει κατάλογο (hub.json), άρα είναι μια θέση με πρόσθετα και όχι πρόσθετο. Το \`${run} plugin look PLACE\` τα δείχνει, και το \`${run} plugin add PLACE NAME\` προσθέτει ένα. Δεν αποθηκεύτηκε τίποτα.`,
  address: `Αυτό είναι διεύθυνση, και εδώ δεν κατεβαίνει τίποτα από το δίκτυο. Το \`${run} plugin get ADDRESS\` σε ρωτά και το κατεβάζει. Ή κατέβασε τον φάκελο με \`git clone ADDRESS FOLDER\`, και δες τον με \`${run} plugin look FOLDER\`. Δεν αποθηκεύτηκε τίποτα.`,
};

export type HubWords = typeof EN;

export function hubWords(language: Language): HubWords {
  return language === "el" ? EL : EN;
}

/** Whoever fills a file with one thing hides no other thing behind it: each kind has a line, with its first places. */
const PLACES = 3;

export function concernLines(
  words: HubWords,
  concerns: readonly Concern[],
  width: number,
): string[] {
  const kinds = new Map<string, Concern[]>();
  for (const concern of concerns) {
    const { code, how, name } = concern;
    const what =
      code === "looks_like_a_name"
        ? words.looksLike(name ?? "")
        : [words.concern(code), how === undefined ? "" : words.how(how)]
            .filter((text) => text !== "")
            .join(", ");
    kinds.set(what, [...(kinds.get(what) ?? []), concern]);
  }
  return [...kinds].map(([what, found]) => {
    const places = found.slice(0, PLACES).map(({ path, line }) => `${path}:${line}`);
    const rest = found.length > PLACES ? [words.more(found.length - PLACES)] : [];
    return aFact(`! ${what}: ${[...places, ...rest].join(", ")}`, width);
  });
}

/** The whole part about what was found, with the sentence that this is no proof. */
export const concernText = (
  words: HubWords,
  concerns: readonly Concern[],
  width: number,
): string[] =>
  concerns.length === 0
    ? [words.nothing]
    : [words.concernsHead, ...concernLines(words, concerns, width), words.concernsEnd];

export const numberLines = (words: HubWords, numbers: readonly Compared[]): string[] => [
  words.numbersHead,
  ...numbers.map(
    ({ name, here, claimed }) => `  ${words.compared(words.number(name), here, claimed)}`,
  ),
];
