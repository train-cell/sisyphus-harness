/**
 * What `plugin add` says, in both languages: a plugin of somebody else comes into the store as a candidate, with the rights that the owner allows
 * (plan §12, addition). What the plugin says of itself is the text of a stranger, and it stands above a question of rights. So every sign in it
 * that a terminal obeys, or that nobody sees, is written out: with one line end more it could write rights of its own under the real ones.
 */
import type { OrganManifest } from "@harness/organ-sdk";
import type { Grant } from "@harness/organ-sdk/hub";
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { wrapped } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import { repeatIn } from "./repeat.ts";
import type { From } from "./standing.ts";

const run = BRAND.command;

/** A right of the kit in plain words. */
const RIGHTS: Readonly<Record<string, readonly [string, string]>> = {
  fs_read: ["reads files", "διαβάζει αρχεία"],
  fs_write: ["writes files", "γράφει αρχεία"],
  process_exec: ["starts programs", "ξεκινά προγράμματα"],
  network_connect: ["connects to the network", "συνδέεται στο δίκτυο"],
  secret_use: ["uses one of your secrets", "χρησιμοποιεί ένα από τα μυστικά σου"],
  memory_read: ["reads the memory", "διαβάζει όσα θυμάται το πρόγραμμα"],
  memory_write: ["writes to the memory", "αλλάζει όσα θυμάται το πρόγραμμα"],
  session_read: ["reads conversations", "διαβάζει τις συνομιλίες σου"],
  ledger_read: ["reads the ledger of costs", "διαβάζει τι έχει ξοδευτεί"],
  gateway_send: ["sends messages through a gateway", "στέλνει μηνύματα από ένα κανάλι σου"],
  cron_register: ["registers scheduled jobs", "ορίζει εργασίες που ξεκινούν μόνες τους"],
  screen_capture: ["captures the screen", "βγάζει εικόνες της οθόνης"],
  microphone_record: ["records from the microphone", "ηχογραφεί από το μικρόφωνο"],
  browser_control: ["controls a browser", "χειρίζεται τον browser"],
  container_run: ["runs programs in a container", "τρέχει προγράμματα σε container"],
  remote_shell: ["opens a remote shell", "ανοίγει τερματικό σε άλλον υπολογιστή"],
  ui_panel: ["shows a panel on the screen", "δείχνει ένα πλαίσιο στην οθόνη"],
  model_call: ["asks a model", "ρωτά ένα μοντέλο"],
};
/** What the scope for all of it means, where a right has a border of its own. */
const WHOLE: Readonly<Record<string, readonly [string, string]>> = {
  fs_read: ["in your project", "σε όλο το έργο σου"],
  fs_write: ["in its own folder", "στον δικό του φάκελο"],
  process_exec: ["all of its own", "όλα τα δικά του"],
};

/** Who allows fewer rights tries it with those. */
const withRights = (rights: unknown): string =>
  typeof rights === "string" ? ` --rights ${rights === "" ? '""' : everySignInALine(rights)}` : "";

const copyOf = ({ address, commit }: From): string =>
  `${run} plugin get ${address} --at ${commit} --to FOLDER`;

const EN = {
  said: repeatIn("en"),
  noFolder: (folder: string) => `there is no folder ${folder}`,
  link: (folder: string) =>
    `${folder} is a link. Give the folder itself: a link is refused, and nothing is stored.`,
  inHome: (folder: string) =>
    `${folder} is inside the harness's own folder. A plugin of somebody else is added from a folder outside it.`,
  licence:
    'A plugin of somebody else needs its licence, at most 128 letters, digits and . + ( ) -. Give it with --license TEXT, for example --license "MIT".',
  switchedOff: (isNew: boolean) =>
    `${isNew ? "New parts are" : "Changes of parts that are in use are"} switched off, so the kernel would take no plugin. \`${run} evolve on\` switches them on. Nothing is stored.`,
  refused: (code: string, detail: string) => `${code}: ${EN.said(detail)}. Nothing is stored.`,
  failing: (check: string, detail: string) => `· ${check}: ${EN.said(detail)}`,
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
  otherFiles: (id: string, names: string) =>
    [
      `The gate takes a new version of ${id} only with the same tools and the same tests, and this one has others: ${names}. Another tool, or other words about one, are something that you allow anew.`,
      EN.wayOut(id),
    ].join("\n"),
  wayOut: (id: string): string =>
    `You can add it as a new part, and then you are asked about all of its rights: put the old one away with \`${run} plugin off ${id}\`, give the new one another ID (organ_id in its organ.json), and add it again. Nothing is stored.`,
  fewer: (rights: string) =>
    `Or allow only the rights that the old one has: --rights ${rights === "" ? '""' : rights}`,
  right: (name: string) => RIGHTS[name]?.[0] ?? name,
  whole: (name: string) => WHOLE[name]?.[0] ?? "for everything",
  only: (scopes: string) => `only ${scopes}`,
  new: (id: string) => `Plugin ${id} from a folder of somebody else:`,
  second: (id: string) => `A new version of ${id}, which is in use:`,
  // Nobody has proven it: whoever writes a plugin can write any name there.
  owner: "owner, as it says itself",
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
  from: "from",
  fromCommit: ({ address, commit }: From) => `${address}, commit ${commit}`,
  /** `from`: its files are gone again, so whoever wants to try it takes a copy that stays. */
  stored: (id: string) =>
    `✓ ${id} is in the store as a candidate, and the kit has checked it. It is NOT in use. It comes into use only when it has won a trial and you have said yes to it, and nothing begins that trial yet, so for now it only waits.`,
  next: (change: string, rights: unknown, from: From | null) =>
    [
      ...(from === null ? [] : [`  get a copy:   ${copyOf(from)}`]),
      `  try it:       ${run} plugin try FOLDER "goal"${withRights(rights)}`,
      `  look at it:   ${run} evolve show ${change}`,
      `  take it back: ${run} undo ${change}`,
    ].join("\n"),
  rejected: (id: string) => `✗ ${id} does not pass the gate. Its reasons:`,
  later:
    "it cannot be checked now, because this computer is busy or low on battery. Nothing is wrong with the plugin, and nothing is stored. Type the same command again later",
};

const EL: typeof EN = {
  said: repeatIn("el"),
  noFolder: (folder) => `δεν υπάρχει ο φάκελος ${folder}`,
  link: (folder) =>
    `Το ${folder} είναι σύνδεσμος, και οι σύνδεσμοι δεν γίνονται δεκτοί. Δώσε τον ίδιο τον φάκελο. Δεν αποθηκεύτηκε τίποτα.`,
  inHome: (folder) =>
    `Το ${folder} είναι μέσα στον φάκελο του προγράμματος. Ένα ξένο πρόσθετο έρχεται από φάκελο έξω από αυτόν.`,
  licence:
    'Ένα ξένο πρόσθετο χρειάζεται την άδειά του: ως 128 λατινικά γράμματα, ψηφία και . + ( ) -. Δώσε την με --license ΚΕΙΜΕΝΟ, για παράδειγμα --license "MIT".',
  switchedOff: (isNew) =>
    `${isNew ? "Δεν μπαίνουν τώρα νέα κομμάτια" : "Δεν αλλάζουν τώρα κομμάτια που είναι σε χρήση"}, γιατί αυτό είναι κλειστό. Το ανοίγει το \`${run} evolve on\`. Δεν αποθηκεύτηκε τίποτα.`,
  refused: (code, detail) => `${code}: ${EL.said(detail)}. Δεν αποθηκεύτηκε τίποτα.`,
  failing: (check, detail) => `· ${check}: ${EL.said(detail)}`,
  away: (id, byOwner) =>
    `Το ${id} είναι στο αρχείο, και εκεί δεν μπαίνει κάτι νέο στη θέση του. Φέρ' το πρώτα πίσω: \`${run} ${byOwner ? "plugin on" : "plugins restore"} ${id}\`. Δεν αποθηκεύτηκε τίποτα.`,
  damaged: (id) =>
    `Το ${id} είναι σε χρήση, αλλά τα αρχεία του χάλασαν: δεν είναι αυτά που είχαν αποθηκευτεί. Έτσι δεν φαίνεται τι θα άλλαζε μια νέα έκδοση, και δεν αποθηκεύτηκε τίποτα. Μια έκδοση που διαβάζεται τη φέρνει πίσω το \`${run} undo last\` ή το \`${run} restore --last-good\`.`,
  taken: (id) =>
    `Το ${id} είναι το όνομα ενός κομματιού σε χρήση που δεν είναι πρόσθετο. Το πρόσθετο χρειάζεται άλλο όνομα: άλλαξε το organ_id στο organ.json του. Δεν αποθηκεύτηκε τίποτα.`,
  ours: (id) =>
    `Το όνομα ${id} το κρατά το ${BRAND.name} για δικούς του κανόνες, διακόπτες, ρυθμίσεις και οδηγίες, και ένα πρόσθετο με αυτό θα έπαιρνε τη θέση τους. Χρειάζεται άλλο όνομα: άλλαξε το organ_id στο organ.json του. Δεν αποθηκεύτηκε τίποτα.`,
  same: (id) => `Αυτή η έκδοση του ${id} είναι ήδη σε χρήση. Δεν αποθηκεύτηκε τίποτα.`,
  open: (id, change) =>
    `Μια άλλη αλλαγή του ${id} είναι στη μέση, και γίνεται μία κάθε φορά. Δες την: \`${run} evolve show ${change}\`. Πάρ' την πίσω: \`${run} undo ${change}\`. Δεν αποθηκεύτηκε τίποτα.`,
  otherRights: (id) =>
    `Αυτή η έκδοση δεν μπορεί να πάρει τη θέση του ${id} που έχεις σε χρήση, γιατί δεν είναι αυτό στο οποίο είπες ναι:`,
  more: (right) => `+ ζητά και αυτό: ${right}`,
  gone: (right) => `- δεν ζητά πια αυτό: ${right}`,
  other: (what, was, is) =>
    `* ${{ owner: "ο κάτοχος", kind: "το είδος", ring: "το επίπεδο" }[what]} είναι ${is}, και ήταν ${was}`,
  otherFiles: (id, names) =>
    [
      `Μια νέα έκδοση του ${id} περνά τον έλεγχο μόνο με τα ίδια εργαλεία και τις ίδιες δοκιμές, και αυτή έχει άλλα: ${names}. Ένα άλλο εργαλείο, ή άλλα λόγια για ένα, τα επιτρέπεις εσύ από την αρχή.`,
      EL.wayOut(id),
    ].join("\n"),
  wayOut: (id) =>
    `Μπορείς να το βάλεις σαν νέο πρόσθετο, και τότε θα ερωτηθείς για όλα τα δικαιώματά του: κλείσε το παλιό με \`${run} plugin off ${id}\`, δώσε στο νέο άλλο όνομα (organ_id στο organ.json του) και πρόσθεσέ το ξανά. Δεν αποθηκεύτηκε τίποτα.`,
  fewer: (rights) =>
    `Ή δώσε του μόνο τα δικαιώματα που έχει το παλιό: --rights ${rights === "" ? '""' : rights}`,
  right: (name) => RIGHTS[name]?.[1] ?? name,
  whole: (name) => WHOLE[name]?.[1] ?? "για όλα",
  only: (scopes) => `μόνο ${scopes}`,
  new: (id) => `Πρόσθετο ${id}, από ξένο φάκελο:`,
  second: (id) => `Νέα έκδοση του ${id}, που είναι σε χρήση:`,
  owner: "κάτοχος, όπως λέει το ίδιο",
  purpose: "τι κάνει",
  kind: "είδος",
  ring: "επίπεδο",
  version: "έκδοση",
  inPlaceOf: (old) => `στη θέση της ${old}`,
  license: "άδεια",
  pin: "αποτύπωμα",
  cost: "χώρος που πιάνει",
  rightsHead: "Δικαιώματα που ζητά (✓ το επιτρέπεις, – όχι):",
  sameRights: "Έχει τα ίδια δικαιώματα με την έκδοση σε χρήση:",
  noRights: "κανένα",
  question: "Να μπει αυτό το πρόσθετο με αυτά τα δικαιώματα;",
  newVersion: "Να μπει αυτή η νέα έκδοση με αυτά τα δικαιώματα;",
  unchanged: "δεν μπήκε τίποτα και δεν αποθηκεύτηκε τίποτα",
  nobody:
    "εδώ δεν μπορεί να ρωτηθεί κανείς. Σε ένα ξένο πρόσθετο λες ναι μόνο εσύ, σε τερματικό. Δεν αποθηκεύτηκε τίποτα",
  from: "από",
  fromCommit: ({ address, commit }) => `${address}, commit ${commit}`,
  stored: (id) =>
    `✓ Το ${id} πέρασε τον έλεγχο και αποθηκεύτηκε. ΔΕΝ είναι σε χρήση. Για να μπει, πρέπει πρώτα να κερδίσει μια δοκιμή και μετά να πεις ναι. Αυτή τη δοκιμή δεν την ξεκινά ακόμη τίποτα, οπότε προς το παρόν το πρόσθετο μόνο περιμένει.`,
  next: (change, rights, from) =>
    [
      ...(from === null ? [] : [`  ένα αντίγραφο: ${copyOf(from)}`]),
      `  δοκίμασέ το:  ${run} plugin try FOLDER "στόχος"${withRights(rights)}`,
      `  δες το:       ${run} evolve show ${change}`,
      `  πάρ' το πίσω: ${run} undo ${change}`,
    ].join("\n"),
  rejected: (id) => `✗ Το ${id} δεν πέρασε τον έλεγχο. Οι λόγοι:`,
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
  /** The address that it was fetched from. */
  readonly from?: From | null;
  /** The version that is in use, or null when none is. */
  readonly live: OrganManifest | null;
  /** The columns of the terminal. */
  readonly width: number;
}

/** What follows a fact below it begins further right than every right does. */
const BELOW = "        ";

export function shownText(words: AddWords, fact: Shown): string {
  const { manifest, allowed, live } = fact;
  const isAllowed = manifest.permissions.every(({ permission }) => allowed.includes(permission));
  return [
    live === null ? words.new(manifest.organ_id) : words.second(manifest.organ_id),
    ...factLines(words, fact),
    live !== null && isAllowed ? words.sameRights : words.rightsHead,
    ...rightLines(words, manifest, allowed),
  ].join("\n");
}

/** What the plugin says of itself, each fact in a line of its own. */
export function factLines(
  words: AddWords,
  { manifest, pin, license, live, width, from = null }: Omit<Shown, "allowed">,
): string[] {
  const version =
    live === null ? manifest.version : `${manifest.version}, ${words.inPlaceOf(live.version)}`;
  return (
    [
      ...(from === null ? [] : [[words.from, words.fromCommit(from)] as const]),
      [words.owner, manifest.owner],
      [words.purpose, words.said(manifest.purpose)],
      [words.kind, manifest.kind],
      [words.ring, manifest.ring],
      [words.version, version],
      [words.license, license],
      // The whole of it: the owner compares it with the one that the maker has published.
      [words.pin, pin],
      [words.cost, `${manifest.prompt_cost_tokens} tokens`],
    ] as const
  ).map(([name, value]) => aFact(`${name}: ${value}`, width));
}

/** One line with the text of a stranger in it: no sign of it gives an order to the terminal, and what is too long goes on far to the right. */
export const aFact = (text: string, width: number): string =>
  `  ${wrapped(everySignInALine(text), width - BELOW.length).replaceAll("\n", `\n${BELOW}`)}`;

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
