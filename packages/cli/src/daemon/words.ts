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
  readonly runs: string;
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
  runs: "runs: nothing runs yet, the scheduler waits for its worker",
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
  runs: "Εκτελέσεις: τίποτα δεν τρέχει ακόμη, ο προγραμματιστής περιμένει τον εργάτη του",
  startFailed: (tail) => `Το συνεχές πρόγραμμα τελείωσε αμέσως. Το αρχείο καταγραφής λέει: ${tail}`,
};

export const daemonWordsOf = (language: Language): DaemonWords =>
  language === "el" ? GREEK : ENGLISH;
