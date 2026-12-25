/** What `plugin add` says, in both languages: a plugin of somebody else comes into the store as a candidate, with the rights that the owner allows (plan §12, addition). */
import type { Language } from "../history/language.ts";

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

const EN = {
  noFolder: (folder: string) => `there is no folder ${folder}`,
  link: (folder: string) =>
    `${folder} is a link. Give the folder itself: a link is refused, and nothing is stored.`,
  inHome: (folder: string) =>
    `${folder} is inside the harness's own folder. A plugin of somebody else is added from a folder outside it.`,
  licence:
    'A plugin of somebody else needs its licence. Give it with --license TEXT, for example --license "MIT".',
  refused: (code: string, detail: string) => `${code}: ${detail}. Nothing is stored.`,
  failing: (check: string, detail: string) => `· ${check}: ${detail}`,
  head: (id: string) => `Plugin ${id} from a folder of somebody else:`,
  rightsHead: "Rights it asks for, and what the owner allows:",
  places: (scopes: readonly string[]) =>
    scopes.includes(".") ? "for everything" : `for ${scopes.join(", ")}`,
  right: (name: string) => RIGHTS[name]?.[0] ?? name,
  question: "Add this plugin with these rights?",
  unchanged: "nothing was added. Nothing is stored",
  notAdded: "✗ Not added. Nothing is stored.",
  nobody:
    "nobody can be asked here: only you can say yes to a plugin of somebody else, at a terminal. Nothing is stored",
  stored: (id: string) =>
    `✓ ${id} is in the store as a candidate, and the kit has checked it. It is NOT in use. Try it with \`plugin try FOLDER "goal"\`: it comes into use only after it has won a trial and you have said yes.`,
  digest: (pin: string) => `pin ${pin.slice(0, 12)}`,
  newVersion: "Add this new version with these rights?",
  moreRights: (id: string) =>
    `${id} is in use now, and this version asks for more rights. The gate refuses a change of a living part that asks for more: put the old one away first with \`plugin off ${id}\`, then add this one.`,
  rejected: (id: string) => `✗ ${id} does not pass the gate. Its reasons:`,
  shown: (fact: Shown) => {
    const { manifest, pin, license, declared, asked, before } = fact;
    const living = before !== null;
    const more = before !== null && asked.some((right) => !before.has(right));
    const lines = [
      living
        ? `A new version of ${manifest.organ_id}:`
        : `Plugin ${manifest.organ_id} from a folder of somebody else:`,
      `  ID: ${manifest.organ_id}`,
      `  owner: ${manifest.owner}`,
      `  purpose: ${manifest.purpose}`,
      `  kind: ${manifest.kind}`,
      `  ring: ${manifest.ring}`,
      `  licence: ${license}`,
      `  pin: ${pin.slice(0, 12)}`,
      `  prompt cost: ${manifest.prompt_cost_tokens} tokens`,
    ];
    if (living && !more) return lines.join("\n");
    lines.push(EN.rightsHead);
    for (const name of declared) {
      const mark = asked.includes(name) ? "✓" : "–";
      const isNew = before !== null && !before.has(name) ? " (new)" : "";
      lines.push(`  ${mark} ${EN.right(name)} ${EN.places(scopesOf(manifest, name))}${isNew}`);
    }
    return lines.join("\n");
  },
};

const EL: typeof EN = {
  noFolder: (folder) => `δεν υπάρχει ο φάκελος ${folder}`,
  link: (folder) =>
    `Το ${folder} είναι σύνδεσμος. Δώστε τον ίδιο τον φάκελο: ο σύνδεσμος απορρίπτεται και τίποτα δεν αποθηκεύεται.`,
  inHome: (folder) =>
    `Το ${folder} είναι μέσα στον δικό του φάκελο του προγράμματος. Ένα πρόσθετο άλλου προστίθεται από φάκελο έξω από αυτόν.`,
  licence:
    'Ένα πρόσθετο άλλου χρειάζεται την άδειά του. Δώστε την με --license ΚΕΙΜΕΝΟ, για παράδειγμα --license "MIT".',
  refused: (code, detail) => `${code}: ${detail}. Τίποτα δεν αποθηκεύεται.`,
  failing: (check, detail) => `· ${check}: ${detail}`,
  head: (id) => `Πρόσθετο ${id} από φάκελο άλλου:`,
  rightsHead: "Δικαιώματα που ζητά, και τι επιτρέπει ο κάτοχος:",
  places: (scopes) => (scopes.includes(".") ? "για όλα" : `για ${scopes.join(", ")}`),
  right: (name) => RIGHTS[name]?.[1] ?? name,
  question: "Να προστεθεί αυτό το πρόσθετο με αυτά τα δικαιώματα;",
  unchanged: "δεν προστέθηκε τίποτα. Τίποτα δεν αποθηκεύεται",
  notAdded: "✗ Δεν προστέθηκε. Τίποτα δεν αποθηκεύεται.",
  nobody:
    "κανείς δεν μπορεί να ρωτηθεί εδώ: μόνο εσείς μπορείτε να πείτε ναι σε πρόσθετο άλλου, σε τερματικό. Τίποτα δεν αποθηκεύεται",
  stored: (id) =>
    `✓ Το ${id} είναι στο κατάστημα ως υποψήφιο, και το κιτ το έχει ελέγξει. ΔΕΝ χρησιμοποιείται. Δοκιμάστε το με \`plugin try FOLDER "στόχος"\`: μπαίνει σε χρήση μόνο αφού κερδίσει μια δοκιμή και αφού πείτε ναι.`,
  digest: (pin) => `αποτύπωμα ${pin.slice(0, 12)}`,
  newVersion: "Να προστεθεί αυτή η νέα έκδοση με αυτά τα δικαιώματα;",
  moreRights: (id) =>
    `Το ${id} είναι σε χρήση τώρα, και αυτή η έκδοση ζητά περισσότερα δικαιώματα. Η πύλη απορρίπτει αλλαγή ζωντανού εξαρτήματος που ζητά περισσότερα: κλείστε πρώτα το παλιό με \`plugin off ${id}\`, και μετά προσθέστε αυτό.`,
  rejected: (id) => `✗ Το ${id} δεν περνά την πύλη. Οι λόγοι:`,
  shown: (fact) => {
    const { manifest, pin, license, declared, asked, before } = fact;
    const living = before !== null;
    const more = before !== null && asked.some((right) => !before.has(right));
    const lines = [
      living
        ? `Νέα έκδοση του ${manifest.organ_id}:`
        : `Πρόσθετο ${manifest.organ_id} από φάκελο άλλου:`,
      `  ταυτότητα: ${manifest.organ_id}`,
      `  κάτοχος: ${manifest.owner}`,
      `  σκοπός: ${manifest.purpose}`,
      `  είδος: ${manifest.kind}`,
      `  δακτύλιος: ${manifest.ring}`,
      `  άδεια: ${license}`,
      `  αποτύπωμα: ${pin.slice(0, 12)}`,
      `  κόστος προτροπής: ${manifest.prompt_cost_tokens} tokens`,
    ];
    if (living && !more) return lines.join("\n");
    lines.push(EL.rightsHead);
    for (const name of declared) {
      const mark = asked.includes(name) ? "✓" : "–";
      const isNew = before !== null && !before.has(name) ? " (νέο)" : "";
      lines.push(`  ${mark} ${EL.right(name)} ${EL.places(scopesOf(manifest, name))}${isNew}`);
    }
    return lines.join("\n");
  },
};

/** What the owner is shown of a plugin: its manifest, its pin, the licence, what it asks, what the owner allows, and the rights of the living version. */
export interface Shown {
  readonly manifest: {
    readonly organ_id: string;
    readonly owner: string;
    readonly purpose: string;
    readonly kind: string;
    readonly ring: string;
    readonly prompt_cost_tokens: number;
    readonly permissions: readonly {
      readonly permission: string;
      readonly scopes: readonly string[];
    }[];
  };
  readonly pin: string;
  readonly license: string;
  readonly declared: readonly string[];
  readonly asked: readonly string[];
  /** The rights of the living version, or null when the part is not living. */
  readonly before: ReadonlySet<string> | null;
}

function scopesOf(manifest: Shown["manifest"], name: string): readonly string[] {
  return manifest.permissions.find(({ permission }) => permission === name)?.scopes ?? [];
}

export function addWords(language: Language): typeof EN {
  return language === "el" ? EL : EN;
}
