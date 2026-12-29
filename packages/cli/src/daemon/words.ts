/** The words of the lasting program's commands, in Greek and in English. Each command says the same thing in both. */
import { BRAND } from "@harness/protocol";
import { ROOM_WORDS } from "../bench/hardware/wait.ts";
import type { Language } from "../history/language.ts";

export interface DaemonWords {
  readonly started: (pid: number) => string;
  readonly alreadyRuns: string;
  readonly notRunning: string;
  readonly stopped: string;
  readonly stopTimedOut: string;
  readonly runningLine: (pid: number | null, since: string | null) => string;
  readonly stoppedLine: string;
  readonly lastLook: (at: string | null) => string;
  /** The jobs begin by themselves only while the program runs. */
  readonly jobs: (on: boolean, count: number) => string;
  readonly noJobs: string;
  readonly unreadable: (count: number) => string;
  readonly atWork: (name: string, since: string) => string;
  readonly lastJob: (name: string, status: string, at: string) => string;
  readonly noLastJob: string;
  readonly nextJob: (name: string, at: string) => string;
  readonly noNextJob: string;
  /** Why the next job has not begun although its time has come. */
  readonly nextWaits: (reasons: readonly string[]) => string;
  /** What a reminder without a channel has said. */
  readonly said: (text: string, at: string) => string;
  /** How many questions wait for the person, and where each of them is answered. */
  readonly waiting: (count: number) => string;
  readonly noneWait: string;
  readonly question: (code: string, summary: string, until: string) => string;
  readonly moreQuestions: (count: number) => string;
  readonly changes: (count: number) => string;
  readonly deliveries: (count: number) => string;
  /** A job that its failures have paused, and what to type. */
  readonly stuckJob: (name: string, id: string) => string;
  readonly moreStuck: (count: number) => string;
  readonly lastError: (at: string, words: string) => string;
  readonly lastSleep: string;
  /** One channel: on or off, running or not, when it last ended, and what comes next. */
  readonly channel: (on: boolean, running: boolean, lastEnd: string | null, next: string) => string;
  /** A channel that is on and has no phone. */
  readonly noPhone: string;
  /** The nightly work: on or off, when it last ended, what comes next, the steps that failed for good, and those that had no more time. */
  readonly nightly: (
    on: boolean,
    lastEnd: string | null,
    next: string | null,
    failed: readonly string[],
    unfinished: readonly string[],
  ) => string;
  /** What the harness has tried for itself in the night of this day. */
  readonly tried: (night: string) => string;
  readonly noNights: string;
  readonly whenItEnds: string;
  readonly tonight: string;
  readonly never: string;
  readonly nothing: string;
  readonly startFailed: (tail: string) => string;
}

const named = (what: string, steps: readonly string[]): string =>
  steps.length === 0 ? "" : `${what}${steps.join(", ")}`;

/** The kernel's own words, and the one that the scheduler adds for away mode. */
type Reasons = Readonly<Record<string, string>>;
const REASONS: Reasons = { ...ROOM_WORDS, away: "away mode is on and does not name the jobs" };
const GREEK_REASONS: Reasons = {
  foreground: "δουλεύει μια δική σου εκτέλεση",
  memory: "η μνήμη κοντεύει να γεμίσει",
  memory_unknown: "δεν ξέρει κανείς πόσο γεμάτη είναι η μνήμη",
  load: "οι επεξεργαστές είναι απασχολημένοι",
  load_unknown: "δεν ξέρει κανείς πόσο απασχολημένοι είναι οι επεξεργαστές",
  gpu: "τα γραφικά είναι απασχολημένα",
  battery: "η μπαταρία είναι χαμηλά",
  battery_unknown: "δεν ξέρει κανείς πόση μπαταρία μένει",
  heat: "ο υπολογιστής έχει ζεσταθεί",
  loaded_model: "στη μνήμη του διακομιστή των μοντέλων είναι άλλο μοντέλο",
  away: "η λειτουργία απουσίας είναι ανοιχτή και δεν αναφέρει τις δουλειές",
};
const inWords = (reasons: readonly string[], words: Reasons): string =>
  reasons.map((why) => words[why] ?? why).join(", ");
/** Why background work waits, for a sentence with `because`. */
export const roomIn = (reasons: readonly string[], language: "el" | "en"): string =>
  inWords(reasons, language === "el" ? GREEK_REASONS : REASONS);

export const ENGLISH: DaemonWords = {
  started: (pid) => `The lasting program started (pid ${pid}).`,
  alreadyRuns: "The lasting program already runs for this home.",
  notRunning: "The lasting program does not run.",
  stopped: "Stopped the lasting program.",
  stopTimedOut: "The lasting program did not end in time. Run the stop again, or look at its log.",
  runningLine: (pid, since) =>
    `running: yes${pid === null ? "" : ` (pid ${pid})`}${since === null ? "" : `, since ${since}`}`,
  stoppedLine: "running: no",
  lastLook: (at) => (at === null ? "last look: never" : `last look: ${at}`),
  jobs: (on, count) =>
    `jobs: ${count}, ${on ? "they begin by themselves" : "none begins by itself while the program does not run (daemon start)"}`,
  noJobs: "jobs: none (cron add makes one)",
  unreadable: (count) => `  ${count} cannot be read, so they never begin: cron`,
  atWork: (name, since) => `  at work now: "${name}", since ${since}`,
  lastJob: (name, status, at) => `  last: "${name}", ${status}, ${at}`,
  noLastJob: "  last: none has run yet",
  nextJob: (name, at) => `  next: "${name}", ${at}`,
  noNextJob: "  next: none",
  nextWaits: (reasons) => `    it waits: ${inWords(reasons, REASONS)}`,
  said: (text, at) => `  reminder: "${text}", ${at}`,
  waiting: (count) => `waits for you: ${count}`,
  noneWait: "waits for you: nothing",
  question: (code, summary, until) =>
    `  ${summary}. Until ${until}. Here: approve ${code} or deny ${code}. Or in the Studio, and in WhatsApp when it is on`,
  moreQuestions: (count) => `  and ${count} more: review`,
  changes: (count) =>
    `  ${count} ${count === 1 ? "change" : "changes"} of the harness itself. Here: evolve. Or in the Studio, under Review`,
  deliveries: (count) =>
    `  ${count} ${count === 1 ? "message" : "messages"} of which nobody knows whether they arrived. Here: gateway questions`,
  stuckJob: (name, id) =>
    `  ${name}: paused after five failures in a row. Why: cron history ${id}. When that is repaired: cron resume ${id}`,
  moreStuck: (count) => `  and ${count} more paused ${count === 1 ? "job" : "jobs"}: cron`,
  lastError: (at, words) => `last trouble: ${at}, ${words}`,
  lastSleep: "after the last sleep:",
  channel: (on, running, lastEnd, next) =>
    `WhatsApp: ${on ? "on" : "off"}, ${running ? "running" : "not running"}, last end ${lastEnd ?? "never"}, next ${next}`,
  noPhone: `  no phone is paired, so it brings nobody anything: ${BRAND.command} gateway whatsapp setup`,
  nightly: (on, lastEnd, next, failed, unfinished) =>
    `nightly work: ${on ? "on" : "off"}, last end ${lastEnd ?? "never"}, next ${next ?? "none"}${named(", failed: ", failed)}${named(", goes on in the next night: ", unfinished)}`,
  tried: (night) => `what the harness tried for itself in the night of ${night}:`,
  noNights: "The harness has not tried anything for itself at night yet.",
  whenItEnds: "when it ends",
  tonight: "at the next look, when the harness is idle",
  never: "never",
  nothing: "none",
  startFailed: (tail) => `The lasting program ended at once. Its log says: ${tail}`,
};

export const GREEK: DaemonWords = {
  started: (pid) => `Το συνεχές πρόγραμμα ξεκίνησε (pid ${pid}).`,
  alreadyRuns: "Το συνεχές πρόγραμμα ήδη τρέχει για αυτό το σπίτι.",
  notRunning: "Το συνεχές πρόγραμμα δεν τρέχει.",
  stopped: "Σταμάτησε το συνεχές πρόγραμμα.",
  stopTimedOut:
    "Το συνεχές πρόγραμμα δεν τελείωσε εγκαίρως. Ξανάδωσε την παύση ή κοίτα το αρχείο καταγραφής.",
  runningLine: (pid, since) =>
    `Τρέχει: ναι${pid === null ? "" : ` (pid ${pid})`}${since === null ? "" : `, από ${since}`}`,
  stoppedLine: "Τρέχει: όχι",
  lastLook: (at) => (at === null ? "Τελευταίος έλεγχος: ποτέ" : `Τελευταίος έλεγχος: ${at}`),
  jobs: (on, count) =>
    `δουλειές: ${count}, ${on ? "αρχίζουν μόνες τους" : "καμία δεν αρχίζει μόνη της όσο το πρόγραμμα δεν τρέχει (daemon start)"}`,
  noJobs: "δουλειές: καμία (φτιάχνεις μία με cron add)",
  unreadable: (count) => `  ${count} δεν διαβάζονται, άρα δεν αρχίζουν ποτέ: cron`,
  atWork: (name, since) => `  δουλεύει τώρα: «${name}», από ${since}`,
  lastJob: (name, status, at) => `  τελευταία: «${name}», ${status}, ${at}`,
  noLastJob: "  τελευταία: δεν έχει τρέξει καμία ακόμη",
  nextJob: (name, at) => `  επόμενη: «${name}», ${at}`,
  noNextJob: "  επόμενη: καμία",
  nextWaits: (reasons) => `    περιμένει: ${inWords(reasons, GREEK_REASONS)}`,
  said: (text, at) => `  υπενθύμιση: «${text}», ${at}`,
  waiting: (count) => `σε περιμένουν: ${count}`,
  noneWait: "σε περιμένει: τίποτα",
  question: (code, summary, until) =>
    `  ${summary}. Έως ${until}. Εδώ: approve ${code} ή deny ${code}. Ή στο Studio, και στο WhatsApp όταν είναι ανοιχτό`,
  moreQuestions: (count) => `  και άλλες ${count}: review`,
  changes: (count) =>
    `  ${count} ${count === 1 ? "αλλαγή" : "αλλαγές"} του ίδιου του harness. Εδώ: evolve. Ή στο Studio, στον Έλεγχο`,
  deliveries: (count) =>
    `  ${count} ${count === 1 ? "μήνυμα" : "μηνύματα"} που κανείς δεν ξέρει αν έφτασαν. Εδώ: gateway questions`,
  stuckJob: (name, id) =>
    `  ${name}: σε παύση μετά από πέντε αποτυχίες στη σειρά. Γιατί: cron history ${id}. Όταν διορθωθεί: cron resume ${id}`,
  moreStuck: (count) =>
    `  και ${count === 1 ? "άλλη μία δουλειά" : `άλλες ${count} δουλειές`} σε παύση: cron`,
  lastError: (at, words) => `τελευταίο πρόβλημα: ${at}, ${words}`,
  lastSleep: "μετά τον τελευταίο ύπνο:",
  channel: (on, running, lastEnd, next) =>
    `WhatsApp: ${on ? "ανοιχτό" : "κλειστό"}, ${running ? "τρέχει" : "δεν τρέχει"}, τελευταίο τέλος ${lastEnd ?? "ποτέ"}, επόμενο ${next}`,
  noPhone: `  δεν έχει συνδεθεί τηλέφωνο, άρα δεν φέρνει τίποτα σε κανέναν: ${BRAND.command} gateway whatsapp setup`,
  nightly: (on, lastEnd, next, failed, unfinished) =>
    `νυχτερινή δουλειά: ${on ? "ανοιχτή" : "κλειστή"}, τελευταίο τέλος ${lastEnd ?? "ποτέ"}, επόμενο ${next ?? "τίποτα"}${named(", απέτυχαν: ", failed)}${named(", συνεχίζει την επόμενη νύχτα: ", unfinished)}`,
  tried: (night) => `τι δοκίμασε το harness για τον εαυτό του τη νύχτα ${night}:`,
  noNights: "Το harness δεν έχει δοκιμάσει ακόμα τίποτα για τον εαυτό του τη νύχτα.",
  whenItEnds: "όταν τελειώσει",
  tonight: "στον επόμενο έλεγχο, όταν το σύστημα είναι αδρανές",
  never: "ποτέ",
  nothing: "τίποτα",
  startFailed: (tail) => `Το συνεχές πρόγραμμα τελείωσε αμέσως. Το αρχείο καταγραφής λέει: ${tail}`,
};

export const daemonWordsOf = (language: Language): DaemonWords =>
  language === "el" ? GREEK : ENGLISH;
