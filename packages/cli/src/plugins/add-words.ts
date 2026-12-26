/**
 * What `plugin add` says, in both languages: a plugin of somebody else comes into the store as a candidate, with the rights that the owner allows
 * (plan §12, addition). What the plugin says of itself is the text of a stranger, and it stands above a question of rights. So every sign in it
 * that a terminal obeys, or that nobody sees, is written out: with one line end more it could write rights of its own under the real ones.
 */
import type { OrganManifest } from "@harness/organ-sdk";
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { wrapped } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import type { Grant } from "./standing.ts";

const run = BRAND.command;

/** A right of the kit in plain words. The Greek is a first draft: a Greek speaker should read it. */
const RIGHTS: Readonly<Record<string, readonly [string, string]>> = {
  fs_read: ["reads files", "διαβάζει αρχεία"],
  fs_write: ["writes files", "γράφει αρχεία"],
  process_exec: ["starts programs", "εκκινεί προγράμματα"],
  network_connect: ["connects to the network", "συνδέεται στο δίκτυο"],
  secret_use: ["uses one of your secrets", "χρησιμοποιεί ένα από τα μυστικά σας"],
  memory_read: ["reads the memory", "διαβάζει τη μνήμη"],
  memory_write: ["writes to the memory", "γράφει στη μνήμη"],
  session_read: ["reads conversations", "διαβάζει συνομιλίες"],
  ledger_read: ["reads the ledger of costs", "διαβάζει το βιβλίο των δαπανών"],
  gateway_send: ["sends messages through a gateway", "στέλνει μηνύματα μέσω πύλης"],
  cron_register: ["registers scheduled jobs", "καταχωρίζει προγραμματισμένες εργασίες"],
  screen_capture: ["captures the screen", "τραβά στιγμιότυπα της οθόνης"],
  microphone_record: ["records from the microphone", "ηχογραφεί από το μικρόφωνο"],
  browser_control: ["controls a browser", "ελέγχει έναν περιηγητή"],
  container_run: ["runs programs in a container", "εκτελεί προγράμματα σε κοντέινερ"],
  remote_shell: ["opens a remote shell", "ανοίγει απομακρυσμένο τερματικό"],
  ui_panel: ["shows a panel on the screen", "εμφανίζει πάνελ στην οθόνη"],
  model_call: ["asks a model", "ζητά από ένα μοντέλο"],
};
/** What the scope for all of it means, where a right has a border of its own. */
const WHOLE: Readonly<Record<string, readonly [string, string]>> = {
  fs_read: ["in your project", "στο έργο σας"],
  fs_write: ["in its own folder", "στον δικό του φάκελο"],
  process_exec: ["all of its own", "όλα τα δικά του"],
};

/** Who allows fewer rights tries it with those. */
const withRights = (rights: unknown): string =>
  typeof rights === "string" ? ` --rights ${rights === "" ? '""' : everySignInALine(rights)}` : "";

const EN = {
  noFolder: (folder: string) => `there is no folder ${folder}`,
  link: (folder: string) =>
    `${folder} is a link. Give the folder itself: a link is refused, and nothing is stored.`,
  inHome: (folder: string) =>
    `${folder} is inside the harness's own folder. A plugin of somebody else is added from a folder outside it.`,
  licence:
    'A plugin of somebody else needs its licence, at most 128 letters, digits and . + ( ) -. Give it with --license TEXT, for example --license "MIT".',
  switchedOff: (isNew: boolean) =>
    `${isNew ? "New parts are" : "Changes of parts that are in use are"} switched off, so the kernel would take no plugin. \`${run} evolve on\` switches them on. Nothing is stored.`,
  refused: (code: string, detail: string) => `${code}: ${detail}. Nothing is stored.`,
  failing: (check: string, detail: string) => `· ${check}: ${detail}`,
  away: (id: string, byOwner: boolean) =>
    `${id} is in the archive, and nothing new comes into its place there. Bring it back first with \`${run} ${byOwner ? "plugin on" : "plugins restore"} ${id}\`. Nothing is stored.`,
  damaged: (id: string) =>
    `${id} is in use, and the version that is in use cannot be read: its files are not what the store has written down. Nobody can say what a new version would change, so nothing is stored. \`${run} undo last\` or \`${run} restore --last-good\` bring back a version that reads.`,
  taken: (id: string) =>
    `${id} is the name of a part in use that is no plugin. A plugin needs another ID: change organ_id in its organ.json. Nothing is stored.`,
  ours: (id: string) =>
    `${id} is a name for the rules, switches, settings and skills of ${BRAND.name} itself, and a plugin with it would take their place. It needs another ID: change organ_id in its organ.json. Nothing is stored.`,
  same: (id: string) => `This very version of ${id} is in use already. Nothing is stored.`,
  open: (id: string, change: string) =>
    `Another change of ${id} is open, and a part has one at a time. \`${run} evolve show ${change}\` shows it, and \`${run} undo ${change}\` takes it back. Nothing is stored.`,
  otherRights: (id: string) =>
    `This version cannot come in the place of the ${id} that is in use, because it is not what you have said yes to:`,
  more: (right: string) => `+ it asks also for this: ${right}`,
  gone: (right: string) => `- it does not name this any more: ${right}`,
  other: (what: "owner" | "kind" | "ring", was: string, is: string) =>
    `* its ${what} is ${is}, and it was ${was}`,
  wayOut: (id: string) =>
    `You can add it as a new part, and then you are asked about all of its rights: put the old one away with \`${run} plugin off ${id}\`, give the new one another ID (organ_id in its organ.json), and add it again. Nothing is stored.`,
  fewer: (rights: string) =>
    `Or allow only the rights that the old one has: --rights ${rights === "" ? '""' : rights}`,
  right: (name: string) => RIGHTS[name]?.[0] ?? name,
  whole: (name: string) => WHOLE[name]?.[0] ?? "for everything",
  only: (scopes: string) => `only ${scopes}`,
  new: (id: string) => `Plugin ${id} from a folder of somebody else:`,
  second: (id: string) => `A new version of ${id}, which is in use:`,
  owner: "owner",
  purpose: "purpose",
  kind: "kind",
  ring: "ring",
  version: "version",
  inPlaceOf: (old: string) => `in the place of ${old}`,
  license: "licence",
  pin: "pin",
  cost: "prompt cost",
  rightsHead: "Rights it asks for (✓ you allow it, – you do not):",
  sameRights: "Its rights are those of the version in use:",
  noRights: "none",
  question: "Add this plugin with these rights?",
  newVersion: "Add this new version with these rights?",
  unchanged: "nothing was added. Nothing is stored",
  nobody:
    "nobody can be asked here: only you can say yes to a plugin of somebody else, at a terminal. Nothing is stored",
  stored: (id: string, change: string, rights: unknown) =>
    [
      `✓ ${id} is in the store as a candidate, and the kit has checked it. It is NOT in use, and it comes into use only when it has won a trial and you have said yes to it.`,
      `  try it:       ${run} plugin try FOLDER "goal"${withRights(rights)}`,
      `  look at it:   ${run} evolve show ${change}`,
      `  take it back: ${run} undo ${change}`,
    ].join("\n"),
  rejected: (id: string) => `✗ ${id} does not pass the gate. Its reasons:`,
  later:
    "it cannot be checked now, because this computer is busy or low on battery. Nothing is wrong with the plugin, and nothing is stored. Type the same command again later",
};

const EL: typeof EN = {
  noFolder: (folder) => `δεν υπάρχει ο φάκελος ${folder}`,
  link: (folder) =>
    `Το ${folder} είναι σύνδεσμος. Δώστε τον ίδιο τον φάκελο: ο σύνδεσμος απορρίπτεται και τίποτα δεν αποθηκεύεται.`,
  inHome: (folder) =>
    `Το ${folder} είναι μέσα στον δικό του φάκελο του προγράμματος. Ένα πρόσθετο άλλου προστίθεται από φάκελο έξω από αυτόν.`,
  licence:
    'Ένα πρόσθετο άλλου χρειάζεται την άδειά του, ως 128 λατινικά γράμματα, ψηφία και . + ( ) -. Δώστε την με --license ΚΕΙΜΕΝΟ, για παράδειγμα --license "MIT".',
  switchedOff: (isNew) =>
    `${isNew ? "Τα νέα εξαρτήματα είναι κλειστά" : "Οι αλλαγές σε εξαρτήματα που χρησιμοποιούνται είναι κλειστές"}, οπότε ο πυρήνας δεν θα δεχόταν πρόσθετο. Ανοίγουν με \`${run} evolve on\`. Τίποτα δεν αποθηκεύεται.`,
  refused: (code, detail) => `${code}: ${detail}. Τίποτα δεν αποθηκεύεται.`,
  failing: (check, detail) => `· ${check}: ${detail}`,
  away: (id, byOwner) =>
    `Το ${id} είναι στο αρχείο, και εκεί δεν μπαίνει τίποτα νέο στη θέση του. Φέρτε το πρώτα πίσω με \`${run} ${byOwner ? "plugin on" : "plugins restore"} ${id}\`. Τίποτα δεν αποθηκεύεται.`,
  damaged: (id) =>
    `Το ${id} χρησιμοποιείται, και η έκδοση που χρησιμοποιείται δεν διαβάζεται: τα αρχεία της δεν είναι αυτά που έχει γράψει το κατάστημα. Κανείς δεν μπορεί να πει τι θα άλλαζε μια νέα έκδοση, οπότε τίποτα δεν αποθηκεύεται. Το \`${run} undo last\` ή το \`${run} restore --last-good\` φέρνουν πίσω μια έκδοση που διαβάζεται.`,
  taken: (id) =>
    `Το ${id} είναι το όνομα ενός εξαρτήματος που χρησιμοποιείται και δεν είναι πρόσθετο. Το πρόσθετο χρειάζεται άλλη ταυτότητα: αλλάξτε το organ_id στο organ.json του. Τίποτα δεν αποθηκεύεται.`,
  ours: (id) =>
    `Το ${id} είναι όνομα για τους κανόνες, τους διακόπτες, τις ρυθμίσεις και τις οδηγίες του ίδιου του ${BRAND.name}, και ένα πρόσθετο με αυτό θα έπαιρνε τη θέση τους. Χρειάζεται άλλη ταυτότητα: αλλάξτε το organ_id στο organ.json του. Τίποτα δεν αποθηκεύεται.`,
  same: (id) => `Αυτή ακριβώς η έκδοση του ${id} χρησιμοποιείται ήδη. Τίποτα δεν αποθηκεύεται.`,
  open: (id, change) =>
    `Μια άλλη αλλαγή του ${id} είναι ανοιχτή, και ένα εξάρτημα έχει μία κάθε φορά. Το \`${run} evolve show ${change}\` τη δείχνει, και το \`${run} undo ${change}\` την παίρνει πίσω. Τίποτα δεν αποθηκεύεται.`,
  otherRights: (id) =>
    `Αυτή η έκδοση δεν μπορεί να μπει στη θέση του ${id} που χρησιμοποιείται, γιατί δεν είναι αυτό στο οποίο έχετε πει ναι:`,
  more: (right) => `+ ζητά και αυτό: ${right}`,
  gone: (right) => `- δεν αναφέρει πια αυτό: ${right}`,
  other: (what, was, is) =>
    `* ${{ owner: "ο κάτοχος", kind: "το είδος", ring: "ο δακτύλιος" }[what]} είναι ${is}, και ήταν ${was}`,
  wayOut: (id) =>
    `Μπορείτε να το προσθέσετε ως νέο εξάρτημα, και τότε ερωτάστε για όλα τα δικαιώματά του: κλείστε το παλιό με \`${run} plugin off ${id}\`, δώστε στο νέο άλλη ταυτότητα (organ_id στο organ.json του) και προσθέστε το ξανά. Τίποτα δεν αποθηκεύεται.`,
  fewer: (rights) =>
    `Ή επιτρέψτε μόνο τα δικαιώματα που έχει το παλιό: --rights ${rights === "" ? '""' : rights}`,
  right: (name) => RIGHTS[name]?.[1] ?? name,
  whole: (name) => WHOLE[name]?.[1] ?? "για όλα",
  only: (scopes) => `μόνο ${scopes}`,
  new: (id) => `Πρόσθετο ${id} από φάκελο άλλου:`,
  second: (id) => `Νέα έκδοση του ${id}, που χρησιμοποιείται:`,
  owner: "κάτοχος",
  purpose: "σκοπός",
  kind: "είδος",
  ring: "δακτύλιος",
  version: "έκδοση",
  inPlaceOf: (old) => `στη θέση της ${old}`,
  license: "άδεια",
  pin: "αποτύπωμα",
  cost: "κόστος προτροπής",
  rightsHead: "Δικαιώματα που ζητά (✓ το επιτρέπετε, – όχι):",
  sameRights: "Τα δικαιώματά του είναι αυτά της έκδοσης που χρησιμοποιείται:",
  noRights: "κανένα",
  question: "Να προστεθεί αυτό το πρόσθετο με αυτά τα δικαιώματα;",
  newVersion: "Να προστεθεί αυτή η νέα έκδοση με αυτά τα δικαιώματα;",
  unchanged: "δεν προστέθηκε τίποτα. Τίποτα δεν αποθηκεύεται",
  nobody:
    "κανείς δεν μπορεί να ρωτηθεί εδώ: μόνο εσείς μπορείτε να πείτε ναι σε πρόσθετο άλλου, σε τερματικό. Τίποτα δεν αποθηκεύεται",
  stored: (id, change, rights) =>
    [
      `✓ Το ${id} είναι στο κατάστημα ως υποψήφιο, και το κιτ το έχει ελέγξει. ΔΕΝ χρησιμοποιείται, και μπαίνει σε χρήση μόνο αφού κερδίσει μια δοκιμή και αφού του πείτε ναι.`,
      `  δοκιμή:    ${run} plugin try FOLDER "στόχος"${withRights(rights)}`,
      `  προβολή:   ${run} evolve show ${change}`,
      `  αναίρεση:  ${run} undo ${change}`,
    ].join("\n"),
  rejected: (id) => `✗ Το ${id} δεν περνά την πύλη. Οι λόγοι:`,
  later:
    "τώρα δεν μπορεί να ελεγχθεί, γιατί ο υπολογιστής έχει άλλη δουλειά ή λίγη μπαταρία. Το πρόσθετο δεν φταίει, και δεν αποθηκεύτηκε τίποτα. Γράψε ξανά την ίδια εντολή αργότερα",
};

export type AddWords = typeof EN;

export function addWords(language: Language): AddWords {
  return language === "el" ? EL : EN;
}

/** What the owner is shown of a plugin before the question. */
export interface Shown {
  readonly manifest: OrganManifest;
  readonly pin: string;
  readonly license: string;
  /** The names of the rights that the owner allows. */
  readonly allowed: readonly string[];
  /** The version that is in use, or null when none is. */
  readonly live: OrganManifest | null;
  /** The columns of the terminal. */
  readonly width: number;
}

/** What follows a fact below it begins further right than every right does. */
const BELOW = "        ";

export function shownText(words: AddWords, fact: Shown): string {
  const { manifest, pin, license, allowed, live, width } = fact;
  const isAllowed = manifest.permissions.every(({ permission }) => allowed.includes(permission));
  const version =
    live === null ? manifest.version : `${manifest.version}, ${words.inPlaceOf(live.version)}`;
  return [
    live === null ? words.new(manifest.organ_id) : words.second(manifest.organ_id),
    ...(
      [
        [words.owner, manifest.owner],
        [words.purpose, manifest.purpose],
        [words.kind, manifest.kind],
        [words.ring, manifest.ring],
        [words.version, version],
        [words.license, license],
        // The whole of it: the owner compares it with the one that the maker has published.
        [words.pin, pin],
        [words.cost, `${manifest.prompt_cost_tokens} tokens`],
      ] as const
    ).map(
      ([name, value]) =>
        `  ${wrapped(`${name}: ${everySignInALine(value)}`, width - BELOW.length).replaceAll("\n", `\n${BELOW}`)}`,
    ),
    live !== null && isAllowed ? words.sameRights : words.rightsHead,
    ...rightLines(words, manifest, allowed),
  ].join("\n");
}

/** Each entry has a line: two of them can name one right with other places. */
export const rightLines = (
  words: AddWords,
  { permissions }: OrganManifest,
  allowed: readonly string[],
): string[] =>
  permissions.length === 0
    ? [`  ${words.noRights}`]
    : permissions.map(
        ({ permission, scopes }) =>
          `  ${allowed.includes(permission) ? "✓" : "–"} ${rightText(words, permission, scopes)}`,
      );

const rightText = (words: AddWords, name: string, scopes: readonly string[]): string =>
  `${words.right(name)}, ${scopes.includes(".") ? words.whole(name) : words.only(everySignInALine(scopes.join(", ")))}`;

export const grantText = (words: AddWords, { permission, scope }: Grant): string =>
  rightText(words, permission, [scope]);
