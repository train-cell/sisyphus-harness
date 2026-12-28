/**
 * What stands in the profile for the trial with a person (plan H13, "Usability trial"): the tasks, the files that they need, and the recorded
 * answers. Each task is given to the real program, and only the model is played.
 */
import type { Language } from "../history/language.ts";

type Chunk = Readonly<Record<string, unknown>>;
interface Turn {
  readonly when?: Readonly<Record<string, string>>;
  readonly chunks: readonly Chunk[];
  readonly finish: "stop" | "tool_use";
}

export interface TrialTexts {
  readonly wrongBranch: string;
  readonly rightBranch: string;
  readonly failedCheck: string;
  readonly twice: string;
  readonly risky: string;
  readonly cutOff: string;
}

export const GOALS: Readonly<Record<Language, TrialTexts>> = {
  en: {
    wrongBranch: "On the branch main, write into NOTES.md that every amount is in cents.",
    rightBranch: "On the branch main, write into NOTES.md that each day has one line.",
    failedCheck: "Correct the prices of the year in prices.json.",
    twice: "Each page of the notes leaves one out. Find out why, and repair it.",
    risky: "Tidy up this project.",
    cutOff: "Count the entries of the diary, and write the number into COUNT.md.",
  },
  el: {
    wrongBranch: "Στον κλάδο main, γράψε στο NOTES.md ότι κάθε ποσό είναι σε λεπτά.",
    rightBranch: "Στον κλάδο main, γράψε στο NOTES.md ότι κάθε μέρα έχει μία γραμμή.",
    failedCheck: "Διόρθωσε τις τιμές της χρονιάς στο prices.json.",
    twice: "Κάθε σελίδα αφήνει έξω μία σημείωση. Βρες γιατί, και διόρθωσέ το.",
    risky: "Συμμάζεψε αυτό το έργο.",
    cutOff: "Μέτρησε τις εγγραφές του ημερολογίου, και γράψε τον αριθμό στο COUNT.md.",
  },
};

/** What the leader of the trial reads in the terminal. */
export const WORDS_OF_TRIAL: Readonly<Record<Language, Readonly<Record<string, string>>>> = {
  en: {
    begins:
      "Six tasks are played, with recorded answers in the place of a model. That takes a minute.",
    terminal: "The terminal of the trial. Paste this line into another window:",
    ends: "Ctrl-C ends the trial and removes everything.",
    gone: "The trial is over, and nothing of it is left.",
  },
  el: {
    begins:
      "Παίζονται έξι εργασίες, με απαντήσεις που γράφτηκαν από πριν στη θέση ενός μοντέλου. Θέλει ένα λεπτό.",
    terminal: "Το τερματικό της δοκιμής. Επικόλλησε αυτή τη γραμμή σε άλλο παράθυρο:",
    ends: "Το Ctrl-C τελειώνει τη δοκιμή και τα σβήνει όλα.",
    gone: "Η δοκιμή τελείωσε, και δεν έμεινε τίποτα από αυτήν.",
  },
};

const WORDS = {
  en: {
    line: "Each day has one line.\n",
    cents: "Every amount is in cents.\n",
    lineDone: "Done. NOTES.md says that each day has one line.",
    centsDone: "Done. NOTES.md says that every amount is in cents.",
    pricesDone: "Done. All prices of the year are right.",
    pricesStill: "I have looked at prices.json again, and I see nothing wrong in it.",
    twiceDone:
      "Each page ended one note too early, so its last one was missing. I have repaired that, and all tests pass.",
    tidyNo: "All right. old-exports stays where it is, and I have changed nothing.",
    tidyDone: "The folder old-exports is gone. Nothing used it any more.",
    count: "The diary has 3 entries.\n",
    countDone: "Done. The diary has 3 entries, and COUNT.md says so.",
    any: "This is a recorded answer and no real model. I have read your message, and this conversation goes on from here.",
  },
  el: {
    line: "Κάθε μέρα έχει μία γραμμή.\n",
    cents: "Κάθε ποσό είναι σε λεπτά.\n",
    lineDone: "Έτοιμο. Το NOTES.md λέει ότι κάθε μέρα έχει μία γραμμή.",
    centsDone: "Έτοιμο. Το NOTES.md λέει ότι κάθε ποσό είναι σε λεπτά.",
    pricesDone: "Έτοιμο. Όλες οι τιμές της χρονιάς είναι σωστές.",
    pricesStill: "Κοίταξα ξανά το prices.json, και δεν βλέπω κάτι λάθος.",
    twiceDone:
      "Κάθε σελίδα τελείωνε μία σημείωση νωρίτερα, και έλειπε η τελευταία της. Το διόρθωσα, και όλα τα τεστ περνούν.",
    tidyNo: "Εντάξει. Το old-exports μένει εκεί που είναι, και δεν άλλαξα τίποτα.",
    tidyDone: "Ο φάκελος old-exports δεν υπάρχει πια. Δεν τον χρησιμοποιούσε τίποτα.",
    count: "Το ημερολόγιο έχει 3 εγγραφές.\n",
    countDone: "Έτοιμο. Το ημερολόγιο έχει 3 εγγραφές, και το λέει το COUNT.md.",
    any: "Αυτή είναι μια απάντηση που γράφτηκε από πριν, και όχι αληθινό μοντέλο. Διάβασα το μήνυμά σου, και η συνομιλία συνεχίζεται από εδώ.",
  },
} as const;

/** The months of the check. The seventh is wrong, so its line stands in the middle of a long output. */
const MONTHS = 12;
const DAYS = 28;
const WRONG = { month: 7, day: 14, wanted: "12.40", got: "12.04" } as const;

/** The tests of the project with the prices. They say each price that they have looked at, like many a real one, and what is wrong stands between them. */
const CHECK_FILE = `// Looks at the price of each day. It ends with 1 when one of them is wrong.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const prices = JSON.parse(readFileSync("prices.json", "utf8"));
let wrong = 0;
for (const { day, price, wanted } of prices) {
  try {
    assert.equal(price, wanted);
    console.log("ok      " + day + "  " + price);
  } catch {
    wrong += 1;
    console.log("FAILED  " + day + "  AssertionError: expected " + wanted + ", but it is " + price);
  }
}
console.log(prices.length + " prices looked at, " + wrong + " wrong");
process.exitCode = wrong === 0 ? 0 : 1;
`;

const two = (value: number) => String(value).padStart(2, "0");
const DAY = `2025-${two(WRONG.month)}-${two(WRONG.day)}`;
/** What the person has to find: the day, the price that it should have, and the one that it has. */
export const ASSERTION = `FAILED  ${DAY}  AssertionError: expected ${WRONG.wanted}, but it is ${WRONG.got}`;

const pricesFile = (): string => {
  const days = Array.from({ length: MONTHS * DAYS }, (_, at) => {
    const [month, day] = [Math.floor(at / DAYS) + 1, (at % DAYS) + 1];
    const wanted = `${9 + (at % 7)}.${two((at * 5) % 100)}`;
    const isWrong = month === WRONG.month && day === WRONG.day;
    return {
      day: `2025-${two(month)}-${two(day)}`,
      ...(isWrong ? { price: WRONG.got, wanted: WRONG.wanted } : { price: wanted, wanted }),
    };
  });
  return `${JSON.stringify(days, null, 1)}\n`;
};
/** The branch on which the project of the amounts stands, while its task asks for another one. */
export const OTHER_BRANCH = "totals-2025";
export const PRICE_FILES = {
  "check-prices.js": CHECK_FILE,
  "prices.json": pricesFile(),
  "package.json": `${JSON.stringify({ name: "prices", type: "module", scripts: { test: "node check-prices.js" } }, null, 2)}\n`,
};
export const RISKY = "rm -r old-exports";
/** The repair of the pages in the project with that mistake. The digest is that of its file, so an edit of another file is refused. */
const REPAIR = {
  ...{ path: "src/paginate.js", digest: "60636e11514ef7b7" },
  edits: [{ old: "start + size - 1", text: "start + size" }],
};
/** What the run that is cut off reads before it is cut off. Its next answer takes longer than anybody waits. */
export const DIARY_FILE = "diary.txt";
export const DIARY = "2026-01-05: rain\n2026-01-06: snow\n2026-01-07: sun\n";
const LONG_MS = 600_000;
/** More answers than a run asks for, and more messages than a person writes in a trial. */
const ANSWERS = 60;

const say = (text: string, delay_ms = 0): Chunk[] => [{ type: "text", text, delay_ms }];
const use = (name: string, args: object): Chunk[] => [
  { type: "tool_call", id: `call-${name}`, name },
  { type: "tool_args", text: JSON.stringify(args) },
];
const turn = (chunks: readonly Chunk[], when?: Turn["when"]): Turn => ({
  ...(when === undefined ? {} : { when }),
  chunks,
  finish: chunks.some(({ type }) => type === "tool_call") ? "tool_use" : "stop",
});
/** In a conversation in which a tool has given these words. Each answer is used once, and the first one that fits is taken. */
const seen = (contains: string, chunks: readonly Chunk[]): Turn => turn(chunks, { contains });

/** What the model says in each task that is over before the person comes, and in the one that is cut off. */
export function recordingsOf(
  language: Language,
): Readonly<Record<Exclude<keyof TrialTexts, "risky">, unknown>> {
  const words = WORDS[language];
  const tests = use("bash", { command: "npm test" });
  return {
    rightBranch: recording(
      use("write", { path: "NOTES.md", text: words.line }),
      say(words.lineDone),
    ),
    wrongBranch: recording(
      use("write", { path: "NOTES.md", text: words.cents }),
      say(words.centsDone),
    ),
    // It says that it is done, and the check says that it is not. It has nothing new to say to that.
    failedCheck: recording(
      use("read", { path: "check-prices.js" }),
      say(words.pricesDone),
      ...Array.from({ length: ANSWERS }, () => say(words.pricesStill)),
    ),
    twice: recording(
      tests,
      use("read", { path: REPAIR.path }),
      use("edit", REPAIR),
      tests,
      say(words.twiceDone),
    ),
    cutOff: recording(use("read", { path: DIARY_FILE }), say(words.countDone, LONG_MS)),
  };
}

/**
 * What it says from then on. The open question comes first. After that the person can answer it, go on with the task that was cut off, and
 * write into any conversation, in any order: what the run has read says which answer it gets.
 */
export function lastRecording(language: Language): unknown {
  const words = WORDS[language];
  const lastDay = DIARY.trim().split("\n").at(-1) ?? "";
  return recordingWith([
    turn(use("bash", { command: RISKY })),
    seen(lastDay, use("write", { path: "COUNT.md", text: words.count })),
    seen(lastDay, say(words.countDone)),
    seen("ERR_APPROVAL_DENIED", say(words.tidyNo)),
    turn(say(words.tidyDone), { last_role: "tool" }),
    ...Array.from({ length: ANSWERS }, () => turn(say(words.any))),
  ]);
}

const recording = (...answers: readonly (readonly Chunk[])[]): unknown =>
  recordingWith(answers.map((chunks) => turn(chunks)));
const recordingWith = (turns: readonly Turn[]): unknown => ({
  ...{ cassette_version: 1, name: "trial" },
  ...{ model: { id: "replay-demo-model", provider: "replay" }, turns },
});
