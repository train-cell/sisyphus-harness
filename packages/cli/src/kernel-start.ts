/** What a person can do when the kernel does not start, or cannot use a file of its folder (plan H12). It says why in its own words, and this says the next step. */
import { BRAND } from "@harness/protocol";
import { codeOf, messageOf } from "./cause.ts";
import { type Language, languageOf } from "./history/language.ts";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * What was kept there was written by a newer build, or by another one, or it is damaged. No command of this one can repair that. These are the
 * words of the ledger from their beginning (`crates/harness-ledger/src/error.rs`): a full disk, a ledger that another program holds and the name
 * of a folder have such words in them too, and nobody has to put a good folder aside for them.
 */
const NEWER =
  /^the kernel did not start: the ledger has migration \d+, which this build does not know/;
const DAMAGED = /^the kernel did not start: the ledger is damaged:/;

const NEW_FOLDER = `APP_HOME=/a/new/folder ${BRAND.command}`;
const DOCTOR = `${BRAND.command} doctor`;
interface Words {
  readonly newer: string;
  readonly aside: string;
  readonly doctor: string;
}
const WORDS: Readonly<Record<Language, Words>> = {
  en: {
    newer: `A newer version has worked in this folder. Use that one again: nothing is lost, and this one has changed nothing. To stay with this version, go back to the copy from before the change: in the folder state of the program (APP_HOME, or ~/${BRAND.homeDir}) give ledger.sqlite, ledger.sqlite-wal and ledger.sqlite-shm other names, and copy the newest file of state/backups to state/ledger.sqlite. What was done after that copy is not in it`,
    aside: `This version cannot use what is kept in the folder of the program (APP_HOME, or ~/${BRAND.homeDir}). Put that folder aside under another name, and do not delete it: your settings and your history are in it. Or begin in another one: ${NEW_FOLDER}`,
    doctor: `What is missing or closed: ${DOCTOR}`,
  },
  el: {
    newer: `Σε αυτόν τον φάκελο δούλεψε νεότερη έκδοση. Χρησιμοποίησε ξανά εκείνη: δεν χάθηκε τίποτα, και αυτή εδώ δεν άλλαξε τίποτα. Για να μείνεις σε αυτή την έκδοση, γύρνα στο αντίγραφο πριν από την αλλαγή: στον φάκελο state του προγράμματος (APP_HOME, αλλιώς ~/${BRAND.homeDir}) δώσε άλλα ονόματα στα ledger.sqlite, ledger.sqlite-wal και ledger.sqlite-shm, και αντίγραψε το νεότερο αρχείο του state/backups στο state/ledger.sqlite. Όσα έγιναν μετά από εκείνο το αντίγραφο δεν θα υπάρχουν σε αυτό`,
    aside: `Αυτή η έκδοση δεν μπορεί να χρησιμοποιήσει όσα κρατά ο φάκελος του προγράμματος (APP_HOME, αλλιώς ~/${BRAND.homeDir}). Βάλε αυτόν τον φάκελο στην άκρη με άλλο όνομα, και μην τον σβήσεις: έχει τις ρυθμίσεις και το ιστορικό σου. Ή ξεκίνα σε άλλον: ${NEW_FOLDER}`,
    doctor: `Τι λείπει ή τι είναι κλειστό: ${DOCTOR}`,
  },
};

/** One line for the person, or nothing when the error is another one. */
export function nextStepOf(error: unknown, env: Env): string | null {
  const words = WORDS[languageOf(env)];
  if (codeOf(error) === "ERR_FILE_CLOSED") return words.doctor;
  if (codeOf(error) !== "ERR_KERNEL_START") return null;
  const why = messageOf(error);
  if (NEWER.test(why)) return words.newer;
  return DAMAGED.test(why) ? words.aside : words.doctor;
}
