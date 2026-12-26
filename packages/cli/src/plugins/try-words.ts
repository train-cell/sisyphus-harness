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
  off: (id: string) => `✓ ${id} is turned off: no run is given it, and nothing uses it`,
  on: (id: string) => `✓ ${id} is turned on again`,
  noFolder: (folder: string) => `there is no folder ${folder}`,
  yesNotTaken: (id: string) =>
    `The yes of ${id} could not be taken back: its files do not read, so its hook_id is not known. Take the yes back with \`hooks withdraw ID\`, with the ID of the hook that \`hooks\` shows for it.`,
};

const EL: typeof EN = {
  refused: (id) => `Το κιτ δεν περνά το ${id}. Τίποτα από αυτό δεν κρατιέται.`,
  failing: (check, detail) => `· ${check}: ${detail}`,
  staged: (id) =>
    `Το ${id} είναι στο κατάστημα ως υποψήφιο. Κανείς δεν το έχει προτείνει, και τίποτα δεν το χρησιμοποιεί.`,
  rights: "Δοκιμάζεται με αυτά τα δικαιώματα (✓), και με κανένα άλλο:",
  toolsOff: `τα εργαλεία των πρόσθετων είναι κλειστά, οπότε η συνομιλία δεν θα είχε κάτι να δοκιμάσει. Τα ανοίγει το \`${switchOn}\`. Δεν ρωτήθηκε κανένα μοντέλο`,
  noTools: (id) =>
    `✓ Το ${id} πέρασε τον έλεγχο. Δεν έχει εργαλεία, οπότε σε μια συνομιλία δεν υπάρχει κάτι να δοκιμαστεί. Δεν ρωτήθηκε κανένα μοντέλο και δεν αποθηκεύτηκε τίποτα.`,
  off: (id) =>
    `✓ Το ${id} είναι κλειστό: καμία εκτέλεση δεν το παίρνει, και τίποτα δεν το χρησιμοποιεί`,
  on: (id) => `✓ Το ${id} είναι ανοιχτό ξανά`,
  noFolder: (folder) => `δεν υπάρχει ο φάκελος ${folder}`,
  yesNotTaken: (id) =>
    `Η έγκριση του ${id} δεν μπόρεσε να αποσυρθεί: τα αρχεία του δεν διαβάζονται, οπότε το hook_id του δεν είναι γνωστό. Απόσυρε την έγκριση με \`hooks withdraw ID\`, με το ID του hook που δείχνει το \`hooks\` για αυτό.`,
};

export function tryWords(language: Language): typeof EN {
  return language === "el" ? EL : EN;
}
