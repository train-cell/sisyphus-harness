/** The words of the lasting program's commands, in Greek and in English. Each command says the same thing in both. */
import type { Language } from "../history/language.ts";

export interface DaemonWords {
  readonly started: (pid: number) => string;
  readonly alreadyRuns: string;
  readonly notRunning: string;
  readonly stopped: string;
  readonly stopTimedOut: string;
  readonly runningLine: (pid: number | null) => string;
  readonly stoppedLine: string;
  readonly lastLook: (at: string | null) => string;
  /** The jobs: the program does not run them yet. */
  readonly jobs: string;
  /** One channel: on or off, running or not, when it last ended, and what comes next. */
  readonly channel: (on: boolean, running: boolean, lastEnd: string | null, next: string) => string;
  /** The nightly work: on or off, when it last ended, what comes next, and the steps that failed for good. */
  readonly nightly: (
    on: boolean,
    lastEnd: string | null,
    next: string | null,
    failed: readonly string[],
  ) => string;
  readonly whenItEnds: string;
  readonly tonight: string;
  readonly never: string;
  readonly nothing: string;
  readonly startFailed: (tail: string) => string;
}

export const ENGLISH: DaemonWords = {
  started: (pid) => `The lasting program started (pid ${pid}).`,
  alreadyRuns: "The lasting program already runs for this home.",
  notRunning: "The lasting program does not run.",
  stopped: "Stopped the lasting program.",
  stopTimedOut: "The lasting program did not end in time. Run the stop again, or look at its log.",
  runningLine: (pid) => (pid === null ? "running: yes" : `running: yes (pid ${pid})`),
  stoppedLine: "running: no",
  lastLook: (at) => (at === null ? "last look: never" : `last look: ${at}`),
  jobs: "jobs: off, the program does not run them yet",
  channel: (on, running, lastEnd, next) =>
    `WhatsApp: ${on ? "on" : "off"}, ${running ? "running" : "not running"}, last end ${lastEnd ?? "never"}, next ${next}`,
  nightly: (on, lastEnd, next, failed) =>
    `nightly work: ${on ? "on" : "off"}, last end ${lastEnd ?? "never"}, next ${next ?? "none"}${failed.length === 0 ? "" : `, failed: ${failed.join(", ")}`}`,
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
  runningLine: (pid) => (pid === null ? "Τρέχει: ναι" : `Τρέχει: ναι (pid ${pid})`),
  stoppedLine: "Τρέχει: όχι",
  lastLook: (at) => (at === null ? "Τελευταίος έλεγχος: ποτέ" : `Τελευταίος έλεγχος: ${at}`),
  jobs: "δουλειές: κλειστές, το πρόγραμμα δεν τις τρέχει ακόμη",
  channel: (on, running, lastEnd, next) =>
    `WhatsApp: ${on ? "ανοιχτό" : "κλειστό"}, ${running ? "τρέχει" : "δεν τρέχει"}, τελευταίο τέλος ${lastEnd ?? "ποτέ"}, επόμενο ${next}`,
  nightly: (on, lastEnd, next, failed) =>
    `νυχτερινή δουλειά: ${on ? "ανοιχτή" : "κλειστή"}, τελευταίο τέλος ${lastEnd ?? "ποτέ"}, επόμενο ${next ?? "τίποτα"}${failed.length === 0 ? "" : `, απέτυχαν: ${failed.join(", ")}`}`,
  whenItEnds: "όταν τελειώσει",
  tonight: "στον επόμενο έλεγχο, όταν το σύστημα είναι αδρανές",
  never: "ποτέ",
  nothing: "τίποτα",
  startFailed: (tail) => `Το συνεχές πρόγραμμα τελείωσε αμέσως. Το αρχείο καταγραφής λέει: ${tail}`,
};

export const daemonWordsOf = (language: Language): DaemonWords =>
  language === "el" ? GREEK : ENGLISH;
