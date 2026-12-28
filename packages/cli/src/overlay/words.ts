/** What the commands of the overlay say, in both languages. The codes are the ones of `python/harness_evolve/overlay/refusals.py`. */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;
/** How many names a sentence has. */
const SOME = 10;

type Say = (about: readonly string[]) => string;

const listed =
  (more: (count: number) => string) =>
  (names: readonly string[]): string =>
    names.length > SOME
      ? `${names.slice(0, SOME).join(", ")} ${more(names.length - SOME)}`
      : names.join(", ");

const some = {
  en: listed((count) => `and ${count} more`),
  el: listed((count) => `και άλλα ${count}`),
};
const files = {
  en: (count: number) => `${count} ${count === 1 ? "file" : "files"}`,
  el: (count: number) => `${count} ${count === 1 ? "αρχείο" : "αρχεία"}`,
};

/** After a way back the record still says that a change is in use, and the files do not have it any more. */
const stillInUse = (say: (id: string) => string) => ({ shadow: say, canary: say, promoted: say });

const EN = {
  stopped: `stopped. How it stands now: ${run} overlay`,
  none: `There is no overlay yet. Your own changes and the ones of the harness that you accept go there: ${run} overlay begin`,
  noCheckout: `this needs a git checkout of ${BRAND.name}, and an installed program has none beside its code. docs/guides/INSTALL.md says what else needs one`,
  release: "release",
  branch: "branch",
  noBranch: "none",
  elsewhere: `The checkout does not stand on the overlay now. git switch overlay brings you there.`,
  own: "your changes on it",
  nothingOwn: "none yet",
  isOut: "taken back",
  changed: "not committed",
  leftOut: "left out by git",
  beside: "unknown to git",
  begun: "begun and not ended in git",
  waits: "Accepted, and not on the overlay:",
  statuses: {
    awaiting_approval: (id: string) => `waits for your yes: ${run} evolve approve ${id}`,
    approved: (id: string) => `has your yes: ${run} overlay take ${id}`,
    ...stillInUse(
      (id) =>
        `the harness has written down that it is in use. To take that back: ${run} undo ${id}`,
    ),
  } as Readonly<Record<string, (id: string) => string>>,
  busy: (who: string) => `${who} works at the overlay now, so this can be different in a moment.`,
  begin: (release: string) =>
    `A branch "overlay" begins on the release ${release}, and the checkout stands on it. Your other branches stay as they are.`,
  ownAlready: (count: number) =>
    `${count} ${count === 1 ? "commit" : "commits"} after the release will count as yours.`,
  edits: (names: readonly string[]) =>
    `${files.en(names.length)} not committed yet become a first commit "Manual changes": ${some.en(names)}`,
  stayBeside: (names: readonly string[]) =>
    `${files.en(names.length)} unknown to git stay as they are and are not on the overlay: ${some.en(names)}`,
  protected: (names: readonly string[]) =>
    `Only a release changes ${names.length === 1 ? "this protected file" : "these protected files"}, so an update will stop there and ask: ${some.en(names)}`,
  askBegin: "Begin the overlay?",
  hasBegun: "The overlay has begun. The checkout stands on it.",
  take: (paths: readonly string[]) =>
    `It comes on the overlay as one commit of its own, in ${files.en(paths.length)}: ${some.en(paths)}`,
  why: "why",
  askTake: "Put it on the overlay?",
  hasTaken: (id: string) => `${id} is on the overlay.`,
  restart: `A program that runs already has the old code until it is started again.`,
  wayBack: (id: string) => `To take it back: ${run} overlay drop ${id}`,
  drop: (paths: readonly string[]) =>
    `A new commit takes it back, in ${files.en(paths.length)}: ${some.en(paths)}. What came later stays.`,
  askDrop: "Take it back?",
  hasDropped: (id: string) => `${id} is not on the overlay any more.`,
  undone: "The harness has written down that you do not want it.",
  notUndone: (id: string, why: string) =>
    `The harness has not written that down yet (${why}): ${run} undo ${id}`,
  needsFrom: `Say where the new release is: ${run} overlay update --from PATH. PATH is a folder with the repository of the project, or a file of git bundle`,
  update: (release: string, from: string, commits: number) =>
    `The release ${release} comes under your changes, in the place of ${from}. It has ${commits} ${commits === 1 ? "commit" : "commits"} more.`,
  stayYours: (names: readonly string[]) =>
    `Your own ${names.length === 1 ? "change stays" : "changes stay"} on it: ${some.en(names)}`,
  filesHere: (paths: readonly string[]) =>
    `Here ${files.en(paths.length)} will change: ${some.en(paths)}`,
  takesLong:
    "First it is built and checked in a folder of its own. That fetches its libraries from the network, needs some gigabytes and can take hours. Its programs run as you do then and can read and write everything that you can, so say yes only when you trust the place that it comes from. You can go on working until then, but not in these files. When a check fails nothing changes here.",
  keepsOwn: (paths: readonly string[]) =>
    `Your own versions of these protected files would stay, in the place of the ones of the release. They keep the harness from harming you, and nobody but you has looked at them: ${some.en(paths)}`,
  onlyYou: "A person has to decide this at a terminal. --yes is not enough for it.",
  askKeepsOwn: "Do your own versions of the protected files stay?",
  askUpdate: "Check it and change to it?",
  steps: {
    setup: "1 of 3: the libraries of the new version",
    check: "2 of 3: all of its checks. This is the long part",
    demo: "3 of 3: a whole task with it",
    waits:
      "All of it has passed. A run of the harness works now, and the files change as soon as it has ended. This waits for an hour at most",
  } as Readonly<Record<string, string>>,
  hasUpdated: (release: string) => `Your overlay stands on ${release} now.`,
  newKernel: `The kernel that runs is still the one from before. Build the one that belongs to the files of now with "scripts/setup.sh" and "cargo build --release -p harness-kernel", and close every window of the harness. The one that runs ends by itself half an hour later, and the next command starts the other one: ${run} doctor`,
  wayBackFrom: `To go back: ${run} overlay back`,
  inMerge: "changed in a merge",
  solveIt: (report: string, to: string) =>
    `Both sides of each file are in ${report}. You can solve it with your own git: "git merge --no-ff ${to}", then a commit, and then the same command again. Or take your own change back first.`,
  keepIt:
    "Take your changes of these files back, or give them to the project, so that a release has them. --keep-own-ring0 keeps your versions, and asks you first.",
  back: (release: string) =>
    `The overlay goes back to the state before the last update, on the release ${release}.`,
  isLeft: (names: readonly string[], left: string) =>
    `What you have done since the update is not on it then: ${some.en(names)}. It stays in git as ${left}`,
  askBack: "Go back?",
  isBack: (release: string) => `Your overlay stands on ${release} again.`,
  /** The engine's own sentence is the English one. */
  refused: {} as Readonly<Record<string, Say>>,
  notes: {} as Readonly<Record<string, Say>>,
};

const EL: typeof EN = {
  stopped: `σταμάτησε. Για να δεις πώς είναι τώρα: ${run} overlay`,
  none: `Δεν υπάρχει ακόμη overlay. Εκεί μπαίνουν οι δικές σου αλλαγές και όσες αλλαγές του harness δέχεσαι: ${run} overlay begin`,
  noCheckout: `αυτό χρειάζεται ένα git checkout του ${BRAND.name}, και ένα εγκατεστημένο πρόγραμμα δεν έχει δίπλα στον κώδικά του. Το docs/guides/INSTALL.md λέει τι άλλο χρειάζεται ένα`,
  release: "έκδοση",
  branch: "κλαδί",
  noBranch: "κανένα",
  elsewhere: `Ο φάκελος του προγράμματος δεν είναι τώρα στο overlay. Με git switch overlay πας εκεί.`,
  own: "οι αλλαγές σου εκεί",
  nothingOwn: "καμία ακόμη",
  isOut: "την πήρες πίσω",
  changed: "χωρίς commit",
  leftOut: "δεν τα γράφει εδώ το git",
  beside: "άγνωστα στο git",
  begun: "κάτι άρχισε στο git και δεν τελείωσε",
  waits: "Έγιναν δεκτές και δεν είναι στο overlay:",
  statuses: {
    awaiting_approval: (id: string) => `περιμένει το ναι σου: ${run} evolve approve ${id}`,
    approved: (id: string) => `έχει το ναι σου: ${run} overlay take ${id}`,
    ...stillInUse(
      (id) => `το harness έχει γράψει ότι είναι σε χρήση. Για να το πάρεις πίσω: ${run} undo ${id}`,
    ),
  },
  busy: (who: string) =>
    `Τώρα δουλεύει στο overlay άλλη εντολή (${who}), οπότε αυτά μπορεί να αλλάξουν σε λίγο.`,
  begin: (release: string) =>
    `Αρχίζει ένα κλαδί «overlay» πάνω στην έκδοση ${release}, και ο φάκελος του προγράμματος πηγαίνει εκεί. Τα άλλα κλαδιά σου μένουν όπως είναι.`,
  ownAlready: (count: number) =>
    count === 1
      ? "Ένα commit μετά την έκδοση θα μετράει ως δικό σου."
      : `${count} commit μετά την έκδοση θα μετράνε ως δικά σου.`,
  edits: (names: readonly string[]) =>
    `Οι αλλαγές χωρίς commit (${files.el(names.length)}) γίνονται ένα πρώτο commit, «Manual changes»: ${some.el(names)}`,
  stayBeside: (names: readonly string[]) =>
    `Το git δεν ξέρει ${files.el(names.length)}. Μένουν όπως είναι, έξω από το overlay: ${some.el(names)}`,
  protected: (names: readonly string[]) =>
    `Προστατευμένα, τα αλλάζει μόνο μια νέα έκδοση. Μια ενημέρωση θα σταματήσει εκεί και θα σε ρωτήσει: ${some.el(names)}`,
  askBegin: "Να αρχίσει το overlay;",
  hasBegun: "Το overlay άρχισε. Ο φάκελος του προγράμματος είναι τώρα εκεί.",
  take: (paths: readonly string[]) =>
    `Μπαίνει στο overlay με ένα δικό της commit, σε ${files.el(paths.length)}: ${some.el(paths)}`,
  why: "γιατί",
  askTake: "Να μπει στο overlay;",
  hasTaken: (id: string) => `Η αλλαγή ${id} είναι στο overlay.`,
  restart: "Ό,τι τρέχει ήδη έχει τον παλιό κώδικα, μέχρι να το ξεκινήσεις ξανά.",
  wayBack: (id: string) => `Για να την πάρεις πίσω: ${run} overlay drop ${id}`,
  drop: (paths: readonly string[]) =>
    `Ένα νέο commit την παίρνει πίσω, σε ${files.el(paths.length)}: ${some.el(paths)}. Ό,τι ήρθε μετά μένει.`,
  askDrop: "Να την πάρουμε πίσω;",
  hasDropped: (id: string) => `Η αλλαγή ${id} δεν είναι πια στο overlay.`,
  undone: "Το harness έγραψε ότι δεν τη θέλεις.",
  notUndone: (id: string, why: string) =>
    `Το harness δεν το έγραψε ακόμη (${why}): ${run} undo ${id}`,
  needsFrom: `Πες πού είναι η νέα έκδοση: ${run} overlay update --from PATH. Το PATH είναι φάκελος με το αποθετήριο του project ή αρχείο του git bundle`,
  update: (release: string, from: string, commits: number) =>
    `Η έκδοση ${release} μπαίνει κάτω από τις αλλαγές σου, στη θέση της ${from}. Έχει ${commits} commit παραπάνω.`,
  stayYours: (names: readonly string[]) =>
    `${names.length === 1 ? "Η δική σου αλλαγή μένει" : "Οι δικές σου αλλαγές μένουν"}: ${some.el(names)}`,
  filesHere: (paths: readonly string[]) =>
    `Εδώ θα ${paths.length === 1 ? "αλλάξει" : "αλλάξουν"} ${files.el(paths.length)}: ${some.el(paths)}`,
  takesLong:
    "Πρώτα χτίζεται και ελέγχεται σε δικό της φάκελο. Κατεβάζει τις βιβλιοθήκες της από το δίκτυο, θέλει μερικά GB και μπορεί να πάρει ώρες. Τα προγράμματά της τρέχουν τότε με τα δικά σου δικαιώματα: διαβάζουν και γράφουν ό,τι κι εσύ, οπότε πες ναι μόνο αν εμπιστεύεσαι το μέρος από όπου την πήρες. Μέχρι τότε μπορείς να δουλεύεις, αλλά όχι σε αυτά τα αρχεία. Αν αποτύχει ένας έλεγχος, εδώ δεν αλλάζει τίποτα.",
  keepsOwn: (paths: readonly string[]) =>
    `Σε αυτά τα προστατευμένα αρχεία θα μείνει η δική σου εκδοχή, στη θέση εκείνης της έκδοσης. Αυτά σε προστατεύουν από λάθη του harness, και κανείς άλλος δεν έχει δει τη δική σου εκδοχή: ${some.el(paths)}`,
  onlyYou: "Αυτό το αποφασίζει μόνο άνθρωπος σε τερματικό. Το --yes δεν αρκεί.",
  askKeepsOwn: "Να μείνει η δική σου εκδοχή στα προστατευμένα αρχεία;",
  askUpdate: "Να ελεγχθεί και να αλλάξουμε σε αυτήν;",
  steps: {
    setup: "1 από 3: οι βιβλιοθήκες της νέας έκδοσης",
    check: "2 από 3: όλοι οι έλεγχοί της. Αυτό παίρνει την πιο πολλή ώρα",
    demo: "3 από 3: μια ολόκληρη εργασία με αυτήν",
    waits:
      "Πέρασαν όλα. Τώρα δουλεύει μια εργασία του harness, και τα αρχεία θα αλλάξουν μόλις τελειώσει. Περιμένω το πολύ μία ώρα",
  },
  hasUpdated: (release: string) => `Το overlay σου πατάει τώρα στην έκδοση ${release}.`,
  newKernel: `Ο πυρήνας που τρέχει είναι ακόμη αυτός που έτρεχε πριν. Χτίσε εκείνον που ταιριάζει στα τωρινά αρχεία με «scripts/setup.sh» και «cargo build --release -p harness-kernel», και κλείσε όλα τα παράθυρα του harness. Αυτός που τρέχει σταματά μόνος του μισή ώρα μετά, και η επόμενη εντολή ξεκινά τον άλλον: ${run} doctor`,
  wayBackFrom: `Για να γυρίσεις πίσω: ${run} overlay back`,
  inMerge: "άλλαξε σε μια ένωση (merge)",
  solveIt: (report: string, to: string) =>
    `Και οι δύο πλευρές κάθε αρχείου είναι στο ${report}. Μπορείς να τα λύσεις με το δικό σου git: «git merge --no-ff ${to}», μετά ένα commit, και μετά πάλι την ίδια εντολή. Ή πάρε πρώτα πίσω τη δική σου αλλαγή.`,
  keepIt:
    "Πάρε πίσω τις αλλαγές σου σε αυτά τα αρχεία ή δώσε τις στο project, για να μπουν σε μια έκδοση. Με το --keep-own-ring0 μένει η δική σου εκδοχή, αφού πρώτα σε ρωτήσει.",
  back: (release: string) =>
    `Το overlay γυρίζει όπως ήταν πριν από την τελευταία ενημέρωση, στην έκδοση ${release}.`,
  isLeft: (names: readonly string[], left: string) =>
    `Όσα έκανες μετά την ενημέρωση δεν θα είναι εκεί: ${some.el(names)}. Μένουν στο git ως ${left}`,
  askBack: "Να γυρίσουμε πίσω;",
  isBack: (release: string) => `Το overlay σου πατάει πάλι στην έκδοση ${release}.`,
  refused: {
    ERR_INVALID_SOURCE_ADDRESS: () =>
      "Η ενημέρωση γίνεται από φάκελο ή αρχείο αυτού του υπολογιστή. Κατέβασέ την πρώτα με το δικό σου git και πες αυτόν τον φάκελο.",
    ERR_NOT_FOUND_SOURCE: ([place]) => `Δεν υπάρχει το ${place}.`,
    ERR_INVALID_SOURCE: ([place, why]) => `Το git δεν μπορεί να διαβάσει το ${place}: ${why}`,
    ERR_INVALID_SOURCE_SHORT: ([place]) =>
      `Το ${place} έχει μόνο το τελευταίο κομμάτι της ιστορίας, οπότε δεν φαίνεται τι ήρθε πριν από αυτή την έκδοση. Πρώτα, σε εκείνον τον φάκελο: git fetch --unshallow`,
    ERR_INVALID_SOURCE_NAME: ([place, ...names]) =>
      `Το ${place} έχει πολλές εκδόσεις. Διάλεξε μία με --release: ${some.el(names)}`,
    ERR_INVALID_SOURCE_OWN: ([place, ...names]) =>
      `Το ${place} είναι τώρα στο δικό σου overlay, και αυτό δεν είναι έκδοση. Πες ποια έκδοση θέλεις με --release. Υπάρχουν: ${some.el(names)}`,
    ERR_NOT_FOUND_IN_SOURCE: ([name, place]) => `Το ${name} δεν υπάρχει στο ${place}.`,
    ERR_INVALID_SAME: ([name]) => `Το overlay πατάει ήδη στην έκδοση ${name}.`,
    ERR_INVALID_OLDER: ([name]) =>
      `Η έκδοση ${name} είναι παλαιότερη από αυτήν που έχεις. Για να γυρίσεις πίσω: ${run} overlay back`,
    ERR_INVALID_RELEASE_RULES: ([path]) =>
      `Δεν διαβάζεται η λίστα με τα προστατευμένα αρχεία αυτής της έκδοσης: ${path}`,
    ERR_STALE_RELEASE: ([name]) => `Η έκδοση ${name} άλλαξε από τότε που την είδες. Δοκίμασε ξανά.`,
    ERR_RECONCILE_UPDATE: (paths) =>
      `Δεν άλλαξε τίποτα. Αυτά τα αρχεία τα αλλάξατε και εσύ και η έκδοση, στο ίδιο σημείο: ${some.el(paths)}`,
    ERR_RING0_OWN: (paths) =>
      `Δεν άλλαξε τίποτα. Αυτά τα προστατευμένα αρχεία τα αλλάζει μόνο μια έκδοση, και τα δικά σου διαφέρουν: ${some.el(paths)}`,
    ERR_UPDATE_RED: ([step, folder, ...failed]) =>
      `Δεν άλλαξε τίποτα. Η νέα έκδοση δεν πέρασε το βήμα «${step}». Όλα όσα είπε είναι στο ${folder}. Απέτυχαν: ${some.el(failed)}`,
    ERR_UPDATE_RED_TIME: ([step, folder, minutes, ...said]) =>
      `Δεν άλλαξε τίποτα. Το βήμα «${step}» της νέας έκδοσης δεν τελείωσε στα ${minutes} λεπτά που έχει, και σταμάτησε. Όλα όσα είπε είναι στο ${folder}: ${some.el(said)}`,
    ERR_UPDATE_RED_OUTPUT: ([step, folder, size, ...said]) =>
      `Δεν άλλαξε τίποτα. Το βήμα «${step}» της νέας έκδοσης έγραψε πάνω από ${size} MB, και σταμάτησε. Η αρχή τους είναι στο ${folder}: ${some.el(said)}`,
    ERR_UPDATE_RED_DISK: ([step, folder, ...said]) =>
      `Δεν άλλαξε τίποτα. Το βήμα «${step}» της νέας έκδοσης σταμάτησε, γιατί ο δίσκος έχει σχεδόν γεμίσει. Όλα όσα είπε είναι στο ${folder}: ${some.el(said)}`,
    ERR_RECONCILE_LEFT: ([folder, ...numbers]) =>
      `Ένα πρόγραμμα έχει ακόμη ανοιχτό τον φάκελο μιας προηγούμενης ενημέρωσης: ${folder}. Ο αριθμός του είναι ${some.el(numbers)}. Δεν άλλαξε τίποτα: κλείσε το και δοκίμασε ξανά.`,
    ERR_NOT_FOUND_KEPT: () => "Δεν υπάρχει κρατημένη προηγούμενη κατάσταση.",
    ERR_BUSY: ([who]) => `Τώρα δουλεύει στο overlay άλλη εντολή: ${who}`,
    ERR_BUSY_HOME: () => "Τα αρχεία αυτού του φακέλου τα αλλάζει τώρα άλλο home του harness.",
    ERR_HUMAN_DRIFT: (names) =>
      `Κάποιος έγραψε σε αυτά τα αρχεία την ίδια στιγμή. Έμειναν όπως τα άφησε, και τίποτα άλλο δεν άλλαξε: ${some.el(names)}`,
    ERR_HUMAN_DRIFT_OPEN: (names) => `Υπάρχουν αλλαγές χωρίς commit: ${some.el(names)}`,
    ERR_HUMAN_DRIFT_HALVES: (names) =>
      `Για το επόμενο commit έχεις διαλέξει άλλη εκδοχή από αυτή που είναι στον δίσκο: ${some.el(names)}`,
    ERR_HUMAN_DRIFT_WAY: (names) =>
      `Δεν άλλαξε τίποτα. Εκεί που θα έμπαιναν νέα αρχεία υπάρχει κάτι που δεν το κρατάει το git: ${some.el(names)}. Βάλε το πρώτα αλλού.`,
    ERR_HUMAN_DRIFT_INDEX: () =>
      "Δεν άλλαξε τίποτα: στο μεταξύ κάποιος διάλεξε άλλα αρχεία για το επόμενο commit του git.",
    ERR_STALE_SHOWN: () =>
      "Ο φάκελος του προγράμματος είναι τώρα σε άλλο commit από αυτό που είδες. Δοκίμασε ξανά.",
    ERR_STALE_BUNDLE: (why) =>
      `Οι μετρήσεις της έγιναν σε άλλη κατάσταση του προγράμματος, οπότε δεν ισχύουν πια: ${some.el(why)}`,
    ERR_INVALID_BEGUN: ([branch]) => `Το overlay υπάρχει ήδη: είναι το κλαδί ${branch}.`,
    ERR_INVALID_BRANCH: ([branch]) =>
      `Υπάρχει ένα κλαδί ${branch}, και κανείς δεν έχει πει από ποια έκδοση ξεκινά. Πήγαινε σε αυτό και πες το commit: ${run} overlay begin --release COMMIT`,
    ERR_NOT_FOUND_RELEASE: ([name]) => `Εδώ δεν υπάρχει commit ${name}.`,
    ERR_INVALID_RELEASE: ([name]) => `Αυτός ο φάκελος δεν προέρχεται από το ${name}.`,
    ERR_INVALID_RELEASE_FILE: (names) =>
      `Η νέα κατάσταση έχει όνομα ή είδος αρχείου που δεν γίνεται δεκτό: ${some.el(names)}`,
    ERR_INVALID_SPARSE: (names) =>
      `Το git δεν γράφει εδώ όλα τα αρχεία, και ό,τι λείπει δεν μπορεί να αλλάξει: ${some.el(names)}. Πρώτα: git sparse-checkout disable`,
    ERR_INVALID_CHECKOUT: ([place]) => `Ο πυρήνας τρέχει από άλλον φάκελο: ${place}`,
    ERR_NOT_FOUND_CHANGE: ([id]) => `Καμία αλλαγή που έγινε δεκτή δεν λέγεται ${id}.`,
    ERR_NOT_FOUND_IN_OVERLAY: ([id]) => `Η αλλαγή ${id} δεν είναι στο overlay.`,
    ERR_NOT_FOUND_OWN: () => "Η έκδοση έχει ήδη όσα έχει το overlay σου.",
    ERR_INVALID_EXPORT_MERGE: ([title]) =>
      `Το «${title}» ενώνει δύο δουλειές. Πες τις αλλαγές που έχει μέσα ή βγάλε τα όλα με --all`,
    ERR_INVALID_SIGN_NAME: () =>
      "Πες με ποιο όνομα φεύγει: --name. Χωρίς < > @ και έως 30 ελληνικά γράμματα (60 λατινικά), γιατί αλλιώς το git γράφει στη θέση του τη διεύθυνση.",
    ERR_INVALID_SIGN_MAIL: () => "Πες με ποια διεύθυνση email φεύγει: --mail",
    ERR_INVALID_PLACE_THERE: ([place]) => `Το ${place} υπάρχει ήδη.`,
    ERR_NOT_FOUND_PLACE: ([place]) => `Δεν υπάρχει ο φάκελος ${place}.`,
    ERR_INVALID_PLACE_INSIDE: ([place, ours]) =>
      `Το ${place} είναι μέσα στο ${ours}. Πες έναν φάκελο έξω από αυτό.`,
    ERR_INVALID_WORDS: ([place, why]) =>
      `Η λίστα ${place} έχει λάθος, οπότε κανείς δεν ξέρει τι πρέπει να ψάξει: ${why}`,
    ERR_RECONCILE_EXPORT: ([title, ...paths]) =>
      `Το «${title}» χρειάζεται και άλλη αλλαγή σου, που δεν την είπες. Αφορά: ${some.el(paths)}. Πες και εκείνη ή βγάλε τα όλα με --all`,
    ERR_RECONCILE_EXPORT_READ: ([name]) =>
      `Δεν γράφτηκε τίποτα. Το ${name} δεν λέει το ίδιο με την αλλαγή από την οποία έγινε. Δοκίμασε ξανά.`,
    ERR_PRIVATE_FOUND: ([count, ...places]) =>
      `Δεν γράφτηκε τίποτα. Δεν επιτρέπεται να φύγουν (${count}): ${some.el(places)}`,
    ERR_INVALID_CHANGE: ([id]) => `Η αλλαγή ${id} είναι ήδη στο overlay.`,
    ERR_APPROVAL_REQUIRED: ([id]) =>
      `Λείπει το δικό σου ναι για την αλλαγή ${id}: ${run} evolve approve ${id}`,
    ERR_RECONCILE_PATCH: ([id]) => `Το patch της αλλαγής ${id} δεν δίνει αυτό που δοκιμάστηκε.`,
    ERR_NOT_FOUND_OVERLAY: () => `Δεν υπάρχει ακόμη overlay: ${run} overlay begin`,
    ERR_INVALID_PLACE: ([place]) =>
      `Ο φάκελος του προγράμματος είναι στο ${place}. Πρώτα: git switch overlay`,
    ERR_IN_USE: (runs) => `Κάποιες εργασίες δουλεύουν τώρα με αυτά τα αρχεία: ${some.el(runs)}`,
    ERR_RECONCILE_BEGUN: (names) => `Κάτι άρχισε εδώ στο git και δεν τελείωσε: ${some.el(names)}`,
    ERR_RECONCILE_CONFLICT: (names) =>
      `Μεταγενέστερες αλλαγές είναι στις ίδιες γραμμές, οπότε δεν άλλαξε τίποτα: ${some.el(names)}`,
    ERR_RECONCILE_SWITCH: ([folder]) =>
      `Στον φάκελο του προγράμματος υπάρχει το ${folder}: μια αλλαγή των αρχείων σταμάτησε στη μέση, και ανήκει σε άλλο home του harness. Την τελειώνει η εντολή overlay με εκείνο το home.`,
    ERR_RECONCILE_JOURNAL: ([place, folder]) =>
      `Το ${place} λέει ότι μια αλλαγή των αρχείων σταμάτησε στη μέση, αλλά είναι χαλασμένο ή άλλου φακέλου. Τα παλιά αρχεία υπάρχουν στο git, και τα νέα στο ${folder}. Όταν το git status δείξει ότι τα αρχεία είναι όπως τα θέλεις, σβήσε και τα δύο.`,
    ERR_RECONCILE_FILE: ([path, why]) =>
      `Το ${path} δεν μπόρεσε να γυρίσει πίσω (${why}). Η εντολή overlay δοκιμάζει ξανά.`,
    ERR_RECONCILE_INDEX: ([why]) =>
      `Τα αρχεία γύρισαν όπως ήταν, αλλά όχι και η λίστα του git για το επόμενο commit (${why}). Η εντολή overlay δοκιμάζει ξανά.`,
    ERR_OVERLAY_FILE: ([path, why]) => `Δεν άλλαξε τίποτα. ${path}: ${why}`,
    ERR_GIT: ([why]) => `Δεν άλλαξε τίποτα. Το git είπε: ${why}`,
  },
  notes: {
    finished: ([kind]) => `Η εντολή overlay ${kind} είχε σταματήσει στη μέση, και τώρα τελείωσε.`,
    taken_back: ([kind]) =>
      `Η εντολή overlay ${kind} είχε σταματήσει στη μέση, και όλα γύρισαν όπως ήταν.`,
    kept: (names) =>
      `Κάποιος είχε γράψει στο μεταξύ σε αυτά τα αρχεία, και έμειναν όπως τα άφησε: ${some.el(names)}`,
    base_found: ([commit]) =>
      `Το git είχε χάσει το όνομα της έκδοσης. Βρέθηκε ξανά: είναι το ${commit}.`,
    no_kernel: () =>
      "Ο πυρήνας δεν απαντά, οπότε κανείς δεν ξέρει αν κάποια εργασία δουλεύει με αυτά τα αρχεία.",
    unreadable: ([id]) => `Δεν διαβάζεται τι είναι η αλλαγή ${id}.`,
    older_projects: ([count, list]) =>
      `Τα ονόματα των project τα πήρα από τις ${count} πιο πρόσφατες συνομιλίες. Αν έχεις παλιότερο project, γράψε το όνομά του στο ${list}, για να το ψάξω και αυτό.`,
    own_release: ([commit]) =>
      `Το commit ${commit} δεν το έχει ούτε tag ούτε κλαδί από αλλού, οπότε μοιάζει δικό σου. Μετά θα μετράει ως η έκδοση: όσα έχει μέσα δεν θα είναι δικές σου αλλαγές, και όποιος δεν το έχει δεν μπορεί να βάλει ό,τι θα δώσεις με το export. Αν ξεκινάς από κανονική έκδοση, πες ποια είναι: --release COMMIT`,
    no_release: ([commit]) =>
      `Το overlay σου ξεκινά από το commit ${commit}, και δεν το έχει ούτε tag ούτε κλαδί από αλλού. Γι' αυτό κοιτάζω και όσα υπήρχαν πριν από τις αλλαγές σου. Το project μπορεί να βάλει τον φάκελο μόνο αν έχει αυτό το commit. Μια κανονική έκδοση μπαίνει από κάτω τους με το overlay update.`,
    not_written_down: ([id, why]) =>
      `Ο πυρήνας δεν έγραψε ακόμη ότι η αλλαγή ${id} είναι σε χρήση: ${why}`,
    still_running: (numbers) =>
      `Ένα πρόγραμμα που ξεκίνησε ένας έλεγχος της έκδοσης τρέχει ακόμη. Δεν δείχνει τίποτα ότι είναι δικό σου, οπότε το άφησα όπως είναι. Ο αριθμός του: ${some.el(numbers)}`,
  },
};

export type OverlayWords = typeof EN;

export const overlayWords = (language: Language): OverlayWords => (language === "el" ? EL : EN);
