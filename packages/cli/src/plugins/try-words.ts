/** What `plugin try`, `plugin off` and `plugin on` say, in both languages: a plugin is a folder that the harness can try, and turn off and on (plan §12, point 6). */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const switchOn = `${BRAND.command} flags set tools.grown on`;

const EN = {
  refused: (id: string) => `The kit does not pass ${id}. Nothing of it is kept.`,
  failing: (check: string, detail: string) => `· ${check}: ${detail}`,
  staged: (id: string) =>
    `${id} is in the store as a candidate. Nobody has proposed it, and nothing uses it.`,
  rights: "It is tried with these rights (✓), and with no others:",
  toolsOff: `the tools of plugins are switched off, so a conversation would have nothing of it. \`${switchOn}\` switches them on. No model was asked`,
  noTools: (id: string) =>
    `✓ ${id} passes the kit. It has no tools, so a conversation has nothing of it to try. No model was asked, and nothing is stored.`,
  off: (id: string) =>
    `✓ ${id} is turned off: no new task is given it. In a task that is at work its tools stop now, and the words that it was given stay until it ends`,
  on: (id: string) => `✓ ${id} is turned on again`,
  noFolder: (folder: string) => `there is no folder ${folder}`,
  yesNotTaken: (id: string) =>
    `The yes of ${id} could not be taken back: its files do not read, so its hook_id is not known. Take the yes back with \`hooks withdraw ID\`, with the ID of the hook that \`hooks\` shows for it.`,
};

const EL: typeof EN = {
  refused: (id) => `Το ${id} δεν πέρασε τον έλεγχο. Δεν κρατήθηκε τίποτα από αυτό.`,
  failing: (check, detail) => `· ${check}: ${detail}`,
  staged: (id) =>
    `Το ${id} αποθηκεύτηκε μόνο για δοκιμή. Δεν είναι σε χρήση, και κανείς δεν το έχει προτείνει.`,
  rights: "Δοκιμάζεται μόνο με αυτά τα δικαιώματα (✓):",
  toolsOff: `τα εργαλεία των πρόσθετων είναι κλειστά, οπότε η συνομιλία δεν θα είχε κάτι να δοκιμάσει. Τα ανοίγει το \`${switchOn}\`. Δεν ρωτήθηκε κανένα μοντέλο`,
  noTools: (id) =>
    `✓ Το ${id} πέρασε τον έλεγχο. Δεν έχει εργαλεία, οπότε σε μια συνομιλία δεν υπάρχει κάτι να δοκιμαστεί. Δεν ρωτήθηκε κανένα μοντέλο και δεν αποθηκεύτηκε τίποτα.`,
  off: (id) =>
    `✓ Το ${id} είναι κλειστό: καμία νέα εργασία δεν το παίρνει. Σε εργασία που τρέχει τα εργαλεία του σταματούν τώρα, και τα λόγια που πήρε μένουν ώσπου να τελειώσει`,
  on: (id) => `✓ Το ${id} είναι ανοιχτό ξανά`,
  noFolder: (folder) => `δεν υπάρχει ο φάκελος ${folder}`,
  yesNotTaken: (id) =>
    `Το ναι σου για το ${id} μένει: τα αρχεία του δεν διαβάζονται, οπότε δεν φαίνεται ποιο hook είναι. Πάρ' το πίσω εσύ με \`hooks withdraw ID\`. Το ID το δείχνει το \`hooks\`.`,
};

export function tryWords(language: Language): typeof EN {
  return language === "el" ? EL : EN;
}
