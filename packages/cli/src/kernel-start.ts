/** What a person can do when the kernel does not start (plan H12). The kernel says why in its own words, and this says the next step. */
import { BRAND } from "@harness/protocol";
import { codeOf, messageOf } from "./cause.ts";
import { type Language, languageOf } from "./history/language.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What was kept there was written by a newer or another build, or it is damaged. No command of this one can repair that. */
const OTHER_VERSION = /\b(?:migration \d+|ledger|schema|database)\b/i;

const NEW_FOLDER = `APP_HOME=/a/new/folder ${BRAND.command}`;
const DOCTOR = `${BRAND.command} doctor`;
const WORDS: Readonly<Record<Language, { readonly aside: string; readonly doctor: string }>> = {
  en: {
    aside: `This version cannot use what is kept in the folder of the program (APP_HOME, or ~/${BRAND.homeDir}). Put that folder aside under another name, and do not delete it: your settings and your history are in it. Or begin in another one: ${NEW_FOLDER}`,
    doctor: `What is missing or closed: ${DOCTOR}`,
  },
  el: {
    aside: `Αυτή η έκδοση δεν μπορεί να χρησιμοποιήσει όσα κρατά ο φάκελος του προγράμματος (APP_HOME, αλλιώς ~/${BRAND.homeDir}). Βάλε αυτόν τον φάκελο στην άκρη με άλλο όνομα, και μην τον σβήσεις: έχει τις ρυθμίσεις και το ιστορικό σου. Ή ξεκίνα σε άλλον: ${NEW_FOLDER}`,
    doctor: `Τι λείπει ή τι είναι κλειστό: ${DOCTOR}`,
  },
};

/** One line for the person, or nothing when the error is another one. */
export function nextStepOf(error: unknown, env: Env): string | null {
  if (codeOf(error) !== "ERR_KERNEL_START") return null;
  const words = WORDS[languageOf(env)];
  return OTHER_VERSION.test(messageOf(error)) ? words.aside : words.doctor;
}
