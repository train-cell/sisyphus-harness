/** What a person reads about jobs, in Greek or in English. */
import { BRAND, type ContractTypes } from "@harness/protocol";
import { type Blueprint, OFFER_FORMAT, type OfferedTask } from "./blueprint.ts";
import type { MissedSummary } from "./decide.ts";
import { rightsOf } from "./rights.ts";
import type { WorkerProblem } from "./worker.ts";

export type Language = "el" | "en";

/** The language of a text: Greek when it holds a Greek letter. */
export const languageOf = (text: string): Language =>
  /\p{Script=Greek}/u.test(text) ? "el" : "en";

/** Why an execution did not succeed. The codes are kept in the summary of the execution. */
export type FailureReason =
  | "deadline"
  | "worker_ended"
  | "interrupted"
  | "worktree"
  | "blueprint"
  | "cancelled"
  | "budget"
  | "run_failed"
  | "command"
  | "record"
  | WorkerProblem;

const REASONS: Record<FailureReason, Record<Language, string>> = {
  deadline: { el: "ξεπέρασε το όριο χρόνου", en: "it went over its time limit" },
  worker_ended: { el: "το πρόγραμμά της σταμάτησε", en: "its program stopped" },
  interrupted: {
    el: "διακόπηκε, και δεν ξαναρχίζει μόνη της για να μη γίνει κάτι δύο φορές",
    en: "it was interrupted, and it does not start again by itself so that nothing happens twice",
  },
  worktree: {
    el: "δεν μπόρεσε να ετοιμαστεί φάκελος εργασίας",
    en: "no working folder could be made for it",
  },
  project: {
    el: "ο φάκελος του έργου της δεν είναι εκεί που ήταν",
    en: "the folder of its project is not there any more",
  },
  blueprint: { el: "η περιγραφή της δεν διαβάζεται", en: "its description cannot be read" },
  cancelled: { el: "ακυρώθηκε", en: "it was cancelled" },
  budget: { el: "τελείωσε το όριο δαπάνης της", en: "it used up its budget" },
  run_failed: { el: "δεν πέρασαν οι έλεγχοί της", en: "its checks did not pass" },
  command: {
    el: "η εντολή της δεν τελείωσε σωστά",
    en: "its command ended with an error",
  },
  record: {
    el: "τελείωσε, και ο πυρήνας δεν δέχτηκε να γράψει το αποτέλεσμά της",
    en: "it ended, and the kernel refused to write its result down",
  },
  model: {
    el: "το μοντέλο της δεν υπάρχει στις ρυθμίσεις ή δεν μπορεί να ρωτηθεί",
    en: "its model is not in the settings, or nobody can ask it",
  },
  key: {
    el: "δεν έχει αποθηκευτεί το κλειδί του μοντέλου της",
    en: "the key of its model is not stored",
  },
  privacy: {
    el: "πρέπει να μείνει σε αυτόν τον υπολογιστή, και το μοντέλο της στέλνει τα λόγια της αλλού",
    en: "it has to stay on this computer, and its model sends its words to another one",
  },
  owner_limit: {
    el: "ένα όριο δαπάνης που έχεις βάλει δεν την αφήνει",
    en: "a spending limit that you have set does not allow it",
  },
  no_room: { el: "ο υπολογιστής δεν είχε χώρο", en: "this computer had no room for it" },
};

export interface ResultNote {
  readonly name: string;
  readonly status: ContractTypes["CronStatus"];
  readonly reason?: FailureReason;
  readonly answer?: string;
  readonly files?: number;
  readonly missed?: MissedSummary;
  /** Questions of the run that nobody has answered in their time. */
  readonly unanswered?: number;
}

export function resultText(note: ResultNote, language: Language): string {
  const isGreek = language === "el";
  const lines: string[] = [];
  if (note.status === "succeeded") {
    if (note.answer === undefined) {
      lines.push(
        isGreek ? `Η εργασία «${note.name}» τελείωσε.` : `The job "${note.name}" is done.`,
      );
    } else lines.push(note.answer);
  } else {
    const why = note.reason === undefined ? "" : `: ${REASONS[note.reason][language]}`;
    lines.push(
      isGreek
        ? `Η εργασία «${note.name}» δεν ολοκληρώθηκε${why}.`
        : `The job "${note.name}" did not finish${why}.`,
    );
    // The first line of it is how it ended, and the rest is what it printed.
    if (note.reason === "command" && note.answer !== undefined) lines.push(note.answer);
  }
  if (note.files !== undefined && note.files > 0) {
    lines.push(
      isGreek
        ? `Αλλαγές σε ${count(note.files, "αρχείο", "αρχεία")} περιμένουν την έγκρισή σου.`
        : `Changes in ${count(note.files, "file", "files")} wait for your approval.`,
    );
  }
  const unanswered = note.unanswered ?? 0;
  if (unanswered > 0) {
    lines.push(
      isGreek
        ? `${count(unanswered, "ερώτησή της έμεινε", "ερωτήσεις της έμειναν")} χωρίς απάντηση, οπότε έκανε λιγότερα από όσα ήθελε.`
        : `${count(unanswered, "question", "questions")} of it had no answer, so it did less than it wanted.`,
    );
  }
  const missed = note.missed?.missed ?? 0;
  if (missed > 0) {
    lines.push(
      isGreek
        ? `Αυτή η εκτέλεση καλύπτει ${count(missed, "ώρα που χάθηκε", "ώρες που χάθηκαν")}.`
        : `This run stands for ${count(missed, "missed time", "missed times")}.`,
    );
  }
  return lines.join("\n");
}

const count = (many: number, one: string, more: string): string =>
  `${many} ${many === 1 ? one : more}`;

export function pausedText(name: string, failures: number, language: Language): string {
  return language === "el"
    ? `Η εργασία «${name}» απέτυχε ${failures} φορές στη σειρά και μπήκε σε παύση. Δες το ιστορικό της, διόρθωσε την αιτία και πάτα «Συνέχεια».`
    : `The job "${name}" failed ${failures} times in a row and is paused. Look at its history, repair the cause and choose "Resume".`;
}

export interface SkippedJob {
  readonly name: string;
  readonly missed: number;
  readonly next: string | null;
}

/** One message for everything that was skipped at once, for example after a night with the computer off. */
export function skippedText(jobs: readonly SkippedJob[], language: Language): string {
  const isGreek = language === "el";
  const head = isGreek
    ? "Όσο το σύστημα δεν έτρεχε, παραλείφθηκαν:"
    : "These were skipped while the harness was not running:";
  const lines = jobs.map((job) => {
    const next = job.next ?? (isGreek ? "καμία" : "none");
    return isGreek
      ? `- «${job.name}»: ${count(job.missed, "φορά", "φορές")}. Επόμενη: ${next}`
      : `- "${job.name}": ${count(job.missed, "time", "times")}. Next: ${next}`;
  });
  return [head, ...lines].join("\n");
}

export interface MovedJob {
  readonly name: string;
  /** The plan that a wrong clock left, and the one that it has now: local times. */
  readonly from: string;
  readonly to: string;
}

export function plannedAgainText(jobs: readonly MovedJob[], language: Language): string {
  const isGreek = language === "el";
  const head = isGreek
    ? "Το ρολόι του υπολογιστή γύρισε πίσω, και αυτές οι εργασίες προγραμματίστηκαν ξανά:"
    : "The clock of the computer went back, and these jobs were planned again:";
  const lines = jobs.map(({ name, from, to }) =>
    isGreek
      ? `- «${name}»: επόμενη ${to}, αντί για ${from}`
      : `- "${name}": next ${to}, instead of ${from}`,
  );
  return [head, ...lines].join("\n");
}

export interface UnreadableNote {
  readonly name: string;
  /** The place and the reason, as `/trigger: …`. */
  readonly problem: string;
}

export function unreadableText(jobs: readonly UnreadableNote[], language: Language): string {
  const isGreek = language === "el";
  const lines = jobs.map(({ name, problem }) => {
    const member = problem.split(":")[0]?.slice(1);
    return isGreek ? `- «${name}» (${member})` : `- "${name}" (${member})`;
  });
  return isGreek
    ? [
        "Αυτές οι εργασίες δεν τρέχουν, γιατί τα στοιχεία τους δεν διαβάζονται:",
        ...lines,
        "Οι άλλες εργασίες συνεχίζουν. Βάλε αυτές σε παύση και φτιάξε νέες με άλλο όνομα.",
      ].join("\n")
    : [
        "These jobs do not run, because their stored records cannot be read:",
        ...lines,
        "The other jobs go on. Pause these and make new ones with other names.",
      ].join("\n");
}

const STATUS: Record<ContractTypes["CronStatus"], Record<Language, string>> = {
  running: { el: "τρέχει", en: "running" },
  succeeded: { el: "ολοκληρώθηκε", en: "done" },
  failed: { el: "απέτυχε", en: "failed" },
  cancelled: { el: "ακυρώθηκε", en: "cancelled" },
  skipped_pressure: { el: "παραλείφθηκε, ο υπολογιστής δεν είχε χώρο", en: "skipped, no room" },
  skipped_quiet: { el: "παραλείφθηκε, ώρες ησυχίας", en: "skipped, quiet hours" },
  skipped_missed: { el: "χάθηκε και παραλείφθηκε", en: "missed and skipped" },
};

export const statusText = (status: ContractTypes["CronStatus"], language: Language): string =>
  STATUS[status][language];

/** Whether a job runs, as a list shows it. */
export function stateText(
  isEnabled: boolean,
  isReadable: boolean,
  language: Language,
  isOver = false,
): string {
  const isGreek = language === "el";
  const paused = isGreek ? "σε παύση" : "paused";
  if (isEnabled && isOver) return isGreek ? "τελείωσε" : "over";
  if (isReadable && isEnabled) return isGreek ? "ενεργή" : "active";
  if (isReadable) return paused;
  const unreadable = isGreek ? "δεν διαβάζεται" : "unreadable";
  return isEnabled ? unreadable : `${paused}, ${unreadable}`;
}

type Pause = NonNullable<ContractTypes["CronJob"]["paused"]>;

const PAUSED_BY: Record<Pause["by"], Record<Language, string>> = {
  owner: { el: "Την έβαλες εσύ σε παύση", en: "You paused it" },
  program: {
    el: "Μπήκε σε παύση με δικό σου λόγο από αλλού, για παράδειγμα από τη συνομιλία",
    en: "It was paused on your word from another place, for example from the chat",
  },
  failures: {
    el: "Μπήκε σε παύση μόνη της, μετά από πέντε αποτυχίες στη σειρά",
    en: "It was paused by itself, after five failures in a row",
  },
};

/** Who paused a job, for whoever wonders why it does not run. `at` is a time on the clock of the job. */
export const pausedByText = ({ by }: Pause, at: string, language: Language): string =>
  `${PAUSED_BY[by][language]}, ${at}.`;

/** Of a one-time job that is over. How its run ended stands in its history. */
export const overText = (language: Language): string =>
  language === "el"
    ? "Η μία της στιγμή πέρασε. Τίποτα δεν την ξεκινά πια από μόνο του."
    : "Its one moment has passed. Nothing starts it by itself any more.";

/** What a live blueprint of the store is: an offer, which is not a job until the owner registers it. */
export const offerText = (language: Language): string =>
  language === "el" ? "προτείνεται, δεν τρέχει ακόμη" : "offered, not registered";

/** What a person should know about an offer: nothing runs from it until a schedule of theirs registers it. */
const offerNote = (language: Language): string =>
  language === "el"
    ? "Αυτή την εργασία την προτείνει ένα πρόσθετο. Δεν έχει δικό της πρόγραμμα, ζώνη ώρας ή επόμενη φορά: τίποτα δεν τρέχει, ώσπου να τα ορίσεις εσύ."
    : "A blueprint of the store offers this job. It has no schedule, no zone and no next moment of its own: nothing runs until you choose them.";

/** One that the harness has made of a habit has a schedule, so one command is enough for the rest. */
const takenBy = (artifact_id: string, language: Language): string =>
  language === "el"
    ? `Το ζητούσες με τα ίδια λόγια περίπου αυτή την ώρα. Δεν τρέχει τίποτα, ώσπου να πεις ναι: ${BRAND.command} cron task --offer ${artifact_id}`
    : `You asked for it in the same words at about this time. Nothing runs until you say yes: ${BRAND.command} cron task --offer ${artifact_id}`;

/** What an offer would do and with which rights, so that a person can choose a schedule for it or leave it. */
export const offerNotes = (
  does: Blueprint | OfferedTask,
  language: Language,
  artifact_id: string,
): string[] => {
  const [reminds, works, rights] =
    language === "el" ? ["Θυμίζει", "Κάνει", "Δικαιώματα"] : ["Reminds of", "Does", "Rights"];
  return [
    does.kind === "remind" ? `${reminds}: ${does.text}` : `${works}: ${does.goal}`,
    `${rights}: ${rightsText(rightsOf(does), language)}`,
    does.format === OFFER_FORMAT ? takenBy(artifact_id, language) : offerNote(language),
  ];
};

type Rights = ContractTypes["CronJob"]["permissions"];

/** What a right is called when it covers everything of its kind, and when it names places. A right that is not here is said by its name. */
const RIGHTS: Partial<
  Record<Rights[number]["permission"], Record<Language, readonly [whole: string, some: string]>>
> = {
  fs_read: { el: ["διαβάζει όλο το έργο", "διαβάζει"], en: ["reads the whole project", "reads"] },
  fs_write: {
    el: ["αλλάζει όλο το έργο", "αλλάζει"],
    en: ["changes the whole project", "changes"],
  },
  process_exec: { el: ["τρέχει εντολές", "τρέχει"], en: ["runs commands", "runs"] },
  memory_read: { el: ["διαβάζει τη μνήμη", ""], en: ["reads the memory", ""] },
  memory_write: { el: ["γράφει στη μνήμη", ""], en: ["writes to the memory", ""] },
  session_read: { el: ["διαβάζει παλιές συνομιλίες", ""], en: ["reads past conversations", ""] },
  ledger_read: { el: ["βλέπει την πορεία των εργασιών", ""], en: ["sees how tasks go", ""] },
  model_call: {
    el: ["ζητά βοήθεια από άλλο μοντέλο", ""],
    en: ["asks another model for help", ""],
  },
};

/** The rights of a job for a person who is about to say yes to them. */
export function rightsText(rights: Rights, language: Language): string {
  if (rights.length === 0) return language === "el" ? "κανένα" : "none";
  return rights
    .map(({ permission, scopes }) => {
      const [whole, some] = RIGHTS[permission]?.[language] ?? ["", ""];
      const isWhole = scopes.includes(".") || scopes.includes("*");
      if (isWhole && whole !== "") return whole;
      return `${some === "" ? permission : some}: ${scopes.join(", ")}`;
    })
    .join(" · ");
}
