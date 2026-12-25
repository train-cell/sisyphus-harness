/** What the commands about one plugin say, in both languages: a plugin is a folder that the harness can try, and turn off and on (plan §12, point 6). */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;

const EN = {
  refused: (id: string) => `The kit does not pass ${id}. Nothing of it is kept.`,
  failing: (check: string, detail: string) => `· ${check}: ${detail}`,
  staged: (id: string) =>
    `${id} is in the store as a candidate. Nobody has proposed it, and nothing uses it.`,
  tryAgain: `${run} plugin try FOLDER GOAL runs a conversation with it.`,
  off: (id: string) => `✓ ${id} is turned off: no run is given it, and nothing uses it`,
  on: (id: string) => `✓ ${id} is turned on again`,
  noFolder: (folder: string) => `there is no folder ${folder}`,
};

const EL: typeof EN = {
  refused: (id) => `Το κιτ δεν περνά το ${id}. Τίποτα από αυτό δεν κρατιέται.`,
  failing: (check, detail) => `· ${check}: ${detail}`,
  staged: (id) =>
    `Το ${id} είναι στο κατάστημα ως υποψήφιο. Κανείς δεν το έχει προτείνει, και τίποτα δεν το χρησιμοποιεί.`,
  tryAgain: `Το ${run} plugin try FOLDER GOAL τρέχει μια συνομιλία με αυτό.`,
  off: (id) =>
    `✓ Το ${id} είναι κλειστό: καμία εκτέλεση δεν το παίρνει, και τίποτα δεν το χρησιμοποιεί`,
  on: (id) => `✓ Το ${id} είναι ανοιχτό ξανά`,
  noFolder: (folder) => `δεν υπάρχει ο φάκελος ${folder}`,
};

export function pluginWords(language: Language): typeof EN {
  return language === "el" ? EL : EN;
}
