/** What a person can do when the kernel does not start, or cannot use a file of its folder or the keys that it keeps (plan H12). It says why in its own words, and this says the next step. */
import { BRAND } from "@harness/protocol";
import { codeOf, messageOf } from "./cause.ts";
import { Refused } from "./errors.ts";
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

/** The kernel cannot read what it keeps for the keys. The words say why (`crates/harness-trust/src/secrets/store.rs`, `secret_place.rs`). */
const KEYS_CODE = "ERR_SECRET_STORE";
/** Of the faults of the store of the system only this one can be unlocked: another system has none, or its store gives strange answers. */
const LOCKED =
  /^the secret store of the system cannot be used: it is locked or does not let this program in/;
const NOT_PRIVATE = /^a file beside the secrets is not private/;

/** The keys could not be read while a task was at work. `run` is what a person types for it. Any other command only did not do what it was asked for. */
class KeysClosedTo extends Refused {
  readonly run: string;

  constructor(error: unknown, run: string) {
    super(codeOf(error), messageOf(error));
    this.run = run;
  }
}
/** An error out of the work on this run, so that its next step can name the run. */
export const inRun = (error: unknown, run: string): unknown =>
  codeOf(error) === KEYS_CODE ? new KeysClosedTo(error, run) : error;

const NEW_FOLDER = `APP_HOME=/a/new/folder ${BRAND.command}`;
const DOCTOR = `${BRAND.command} doctor`;
const C = BRAND.command;
interface Words {
  readonly keychain: string;
  /** The same where the Secret Service keeps the keys. */
  readonly keyring: string;
  readonly notPrivate: string;
  /** Why a task has ended, although its model may need no key, and how it goes on. */
  readonly task: (run: string) => string;
  readonly newer: string;
  readonly aside: string;
  readonly doctor: string;
}
const WORDS: Readonly<Record<Language, Words>> = {
  en: {
    keychain: `The keys are in your own keychain, most often the one that is called login, under the name ${BRAND.bundleId}. Unlock it in the app Keychain Access, or type: security unlock-keychain. When macOS asks whether the kernel may read a key, allow it. A key that you do not need any more goes away after that: ${C} key delete NAME`,
    keyring: `The keys are in the keyring of your session (Secret Service), under the name ${BRAND.bundleId}. Unlock it. A key that you do not need any more goes away after that: ${C} key delete NAME`,
    notPrivate: `The file is in the folder secrets of the program (APP_HOME, or ~/${BRAND.homeDir}). It has to be yours, and nobody else may read it: chmod 600 FILE`,
    task: (run) =>
      `The task has ended although its model may need no key: the kernel reads every stored key, so that it can take it out of what a model says and reads. When it can read them again, go on: ${C} resume ${run}`,
    newer: `A newer version has worked in this folder. Use that one again: nothing is lost, and this one has changed nothing. To stay with this version, go back to the copy from before the change: in the folder state of the program (APP_HOME, or ~/${BRAND.homeDir}) give ledger.sqlite, ledger.sqlite-wal and ledger.sqlite-shm other names, and copy the newest file of state/backups to state/ledger.sqlite. What was done after that copy is not in it`,
    aside: `This version cannot use what is kept in the folder of the program (APP_HOME, or ~/${BRAND.homeDir}). Put that folder aside under another name, and do not delete it: your settings and your history are in it. Or begin in another one: ${NEW_FOLDER}`,
    doctor: `What is missing or closed: ${DOCTOR}`,
  },
  el: {
    keychain: `Τα κλειδιά βρίσκονται στη δική σου κλειδοθήκη, συνήθως σε αυτή που λέγεται login, με το όνομα ${BRAND.bundleId}. Ξεκλείδωσέ την στην εφαρμογή Keychain Access, ή γράψε: security unlock-keychain. Όταν το macOS ρωτήσει αν ο πυρήνας μπορεί να διαβάσει ένα κλειδί, επίτρεψέ το. Ένα κλειδί που δεν το χρειάζεσαι πια φεύγει ύστερα από αυτό: ${C} key delete ΟΝΟΜΑ`,
    keyring: `Τα κλειδιά βρίσκονται στην κλειδοθήκη της συνεδρίας σου (Secret Service), με το όνομα ${BRAND.bundleId}. Ξεκλείδωσέ την. Ένα κλειδί που δεν το χρειάζεσαι πια φεύγει ύστερα από αυτό: ${C} key delete ΟΝΟΜΑ`,
    notPrivate: `Το αρχείο είναι στον φάκελο secrets του προγράμματος (APP_HOME, αλλιώς ~/${BRAND.homeDir}). Πρέπει να είναι δικό σου και να μην το διαβάζει κανείς άλλος: chmod 600 ΑΡΧΕΙΟ`,
    task: (run) =>
      `Η εργασία τελείωσε, ακόμη κι αν το μοντέλο της δεν θέλει κλειδί: ο πυρήνας διαβάζει κάθε αποθηκευμένο κλειδί, για να το βγάζει από όσα λέει και διαβάζει ένα μοντέλο. Όταν μπορεί να τα διαβάσει ξανά, συνέχισε: ${C} resume ${run}`,
    newer: `Σε αυτόν τον φάκελο δούλεψε νεότερη έκδοση. Χρησιμοποίησε ξανά εκείνη: δεν χάθηκε τίποτα, και αυτή εδώ δεν άλλαξε τίποτα. Για να μείνεις σε αυτή την έκδοση, γύρνα στο αντίγραφο πριν από την αλλαγή: στον φάκελο state του προγράμματος (APP_HOME, αλλιώς ~/${BRAND.homeDir}) δώσε άλλα ονόματα στα ledger.sqlite, ledger.sqlite-wal και ledger.sqlite-shm, και αντίγραψε το νεότερο αρχείο του state/backups στο state/ledger.sqlite. Όσα έγιναν μετά από εκείνο το αντίγραφο δεν θα υπάρχουν σε αυτό`,
    aside: `Αυτή η έκδοση δεν μπορεί να χρησιμοποιήσει όσα κρατά ο φάκελος του προγράμματος (APP_HOME, αλλιώς ~/${BRAND.homeDir}). Βάλε αυτόν τον φάκελο στην άκρη με άλλο όνομα, και μην τον σβήσεις: έχει τις ρυθμίσεις και το ιστορικό σου. Ή ξεκίνα σε άλλον: ${NEW_FOLDER}`,
    doctor: `Τι λείπει ή τι είναι κλειστό: ${DOCTOR}`,
  },
};

/** One line for the person, or nothing when the error is another one. */
export function nextStepOf(
  error: unknown,
  env: Env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const words = WORDS[languageOf(env)];
  if (codeOf(error) === KEYS_CODE) return keysStep(error, words, platform);
  if (codeOf(error) === "ERR_FILE_CLOSED") return words.doctor;
  if (codeOf(error) !== "ERR_KERNEL_START") return null;
  const why = messageOf(error);
  if (NEWER.test(why)) return words.newer;
  return DAMAGED.test(why) ? words.aside : words.doctor;
}

/** What opens the store of the keys, when that is known, and how a task goes on that has ended for it. */
function keysStep(error: unknown, words: Words, platform: NodeJS.Platform): string | null {
  const why = messageOf(error);
  const steps: string[] = [];
  if (LOCKED.test(why)) steps.push(platform === "darwin" ? words.keychain : words.keyring);
  if (NOT_PRIVATE.test(why)) steps.push(words.notPrivate);
  if (error instanceof KeysClosedTo) steps.push(words.task(error.run));
  return steps.length === 0 ? null : steps.join(". ");
}
