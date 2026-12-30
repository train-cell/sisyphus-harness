/**
 * The words of `cron` in the terminal, in English and in Greek (decision D40). The command and its test read the same table, so a word
 * that a person sees is in one place only.
 */
import type { Language } from "../history/language.ts";

export interface CronWords {
  readonly none: string;
  readonly question: string;
  readonly unchanged: string;
  readonly nobody: string;
  readonly schedule: string;
  readonly zone: string;
  readonly next: string;
  readonly says: string;
  readonly rights: string;
  readonly noRights: string;
  readonly channel: string;
  readonly noChannel: string;
  readonly noRuns: string;
  readonly needsWhen: string;
  readonly needsDoes: string;
  readonly needsJob: (command: string) => string;
  readonly saved: (name: string) => string;
  readonly paused: (name: string) => string;
  readonly resumed: (name: string) => string;
  /** Why a paused job does not run when somebody asks for one run. The way on stands after it. */
  readonly isPaused: (name: string) => string;
  /** What to type so that a job which a person has paused goes on. */
  readonly goesOn: (id: string) => string;
  /** The same for one that its failures have paused: first the cause. */
  readonly goesOnRepaired: (id: string) => string;
  /** Of a job whose next moment is over and that nobody has begun. */
  readonly missed: string;
  readonly asked: (name: string) => string;
  /** Said after `asked` while no lasting program runs: then nothing starts the run yet. */
  readonly waitsForDaemon: string;
  /** The heading of the offers, which are blueprints of the store and not jobs. */
  readonly offers: string;
  readonly ambiguous: (text: string, ids: readonly string[]) => string;
}

const ENGLISH: CronWords = {
  none: "no jobs",
  question: "Save this job?",
  unchanged: "nothing was saved",
  nobody: "nobody can be asked here. Look at the job above and add --yes",
  schedule: "Schedule",
  zone: "Zone",
  next: "Next",
  says: "It says",
  rights: "Rights",
  noRights: "none: it only says its text",
  channel: "Answer to",
  noChannel:
    "only its history, daemon status and the first page of the Studio. No message is sent (--channel whatsapp sends one)",
  noRuns: "no runs yet",
  needsWhen: 'cron add needs WHEN: the schedule in words, such as "every day at 9"',
  needsDoes: "cron add needs --does TEXT: what the job says when it runs",
  needsJob: (command) => `cron ${command} needs JOB: the ID of a job, from: cron`,
  saved: (name) => `✓ ${name} is saved`,
  paused: (name) => `✓ ${name} is paused: no moment runs until it is resumed`,
  resumed: (name) => `✓ ${name} runs again from now on`,
  isPaused: (name) => `${name} is paused, so it does not run now.`,
  goesOn: (id) => `It goes on with: cron resume ${id}`,
  goesOnRepaired: (id) => `Why: cron history ${id}. When that is repaired: cron resume ${id}`,
  missed:
    "This moment is over, and nothing was running that could begin it. When the lasting program runs again (daemon start), it runs the job late or leaves it out, as the job says",
  asked: (name) => `✓ ${name} is asked to run once, when it is free`,
  waitsForDaemon:
    "  nothing starts it yet: the lasting program is not running. Start it with: daemon start",
  offers:
    "Offers: blueprints the store has, not jobs. Nothing runs from them until you make a job of your own with cron add or cron task",
  ambiguous: (text, ids) =>
    `"${text}" starts more than one job: ${ids.join(", ")}. Write more of the ID`,
};

const GREEK: CronWords = {
  none: "καμία δουλειά",
  question: "Να αποθηκευτεί η δουλειά;",
  unchanged: "δεν αποθηκεύτηκε τίποτα",
  nobody: "εδώ δεν μπορεί να ρωτηθεί κανείς. Κοίτα τη δουλειά πιο πάνω και βάλε --yes",
  schedule: "Πρόγραμμα",
  zone: "Ζώνη",
  next: "Επόμενα",
  says: "Λέει",
  rights: "Δικαιώματα",
  noRights: "κανένα: μόνο λέει το κείμενό της",
  channel: "Απάντηση σε",
  noChannel:
    "μόνο στο ιστορικό της, στο daemon status και στην πρώτη σελίδα του Studio. Δεν στέλνεται μήνυμα (με --channel whatsapp στέλνεται)",
  noRuns: "δεν έχει τρέξει ακόμη",
  needsWhen: "η cron add χρειάζεται WHEN: το πρόγραμμα με λόγια, π.χ. «κάθε μέρα στις 9»",
  needsDoes: "η cron add χρειάζεται --does ΚΕΙΜΕΝΟ: τι λέει η δουλειά όταν τρέχει",
  needsJob: (command) => `η cron ${command} χρειάζεται το JOB: το ID μιας δουλειάς, από την cron`,
  saved: (name) => `✓ Η δουλειά «${name}» αποθηκεύτηκε`,
  paused: (name) => `✓ Η δουλειά «${name}» είναι σε παύση: καμία στιγμή δεν τρέχει ως τη συνέχιση`,
  resumed: (name) => `✓ Η δουλειά «${name}» ξανατρέχει από τώρα`,
  isPaused: (name) => `Η δουλειά «${name}» είναι σε παύση, οπότε δεν τρέχει τώρα.`,
  goesOn: (id) => `Συνεχίζει με: cron resume ${id}`,
  goesOnRepaired: (id) => `Γιατί: cron history ${id}. Όταν διορθωθεί: cron resume ${id}`,
  missed:
    "Αυτή η στιγμή πέρασε και δεν έτρεχε κάτι να την ξεκινήσει. Όταν ξανατρέξει το συνεχές πρόγραμμα (daemon start), την κάνει αργότερα ή την αφήνει, όπως λέει η δουλειά",
  asked: (name) => `✓ Ζητήθηκε μία εκτέλεση της «${name}», όταν είναι ελεύθερη`,
  waitsForDaemon:
    "  τίποτα δεν την ξεκινά ακόμη: το συνεχές πρόγραμμα δεν τρέχει. Ξεκίνα το με: daemon start",
  offers:
    "Προτάσεις: σχέδια που έχει το αποθηκευτικό, όχι δουλειές. Τίποτα δεν τρέχει από αυτά, ώσπου να φτιάξεις δική σου δουλειά με την cron add ή την cron task",
  ambiguous: (text, ids) =>
    `Το «${text}» αντιστοιχεί σε περισσότερες από μία δουλειές: ${ids.join(", ")}. Γράψε περισσότερα από το ID`,
};

export const cronWordsOf = (language: Language): CronWords => (language === "el" ? GREEK : ENGLISH);
