/** `folders` and what the person says about one: which of the things that a folder starts by itself may start (plan §6.1). */
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { lookAt } from "../look-at.ts";
import { type Look, localTime } from "../show/look.ts";
import { rowsText } from "../show/question.ts";
import { actRows, questionRows } from "../work/folder-gate.ts";
import { type FolderWords, folderWordsOf } from "../work/folder-words.ts";
import {
  type Act,
  type Answered,
  actsOf,
  answersIn,
  keepAnswer,
  saidOf,
  takeAnswerBack,
  type Word,
} from "../work/folders.ts";
import { projectAt } from "../work/project.ts";

export const folders: Command = {
  name: "folders",
  places: [],
  options: {},
  summary: "what your project folders may start by themselves, as you have said",
  help: `A project can bring MCP servers and tests, and both are programs. Before the first task that would start the tests of a folder without
a question you are asked once, at a terminal. The answer is for exactly what the folder starts now: one that changes is asked about again.
This lists your answers. Where nobody can be asked, a task does not run such tests without an earlier yes, and its receipt says so.`,
  async run({ output, kernel, look }) {
    const words = folderWordsOf(look.language);
    const answered = await answersIn(kernel.appHome);
    const listed = await Promise.all(answered.map(stand));
    output.result({ folders: listed }, () =>
      listed.length === 0
        ? words.none
        : listed.map((one) => standText(one, words, look)).join("\n\n"),
    );
    return EXIT.success;
  },
};

export const foldersAllow: Command = {
  name: "folders allow",
  places: ["FOLDER?"],
  options: {},
  summary: "let a project folder start its tests, as they are now",
  help: `FOLDER is the project (the folder you are in). It shows everything that the folder starts, and asks. Only you can say yes, so it needs a
terminal and there is no option for it. A server of the folder still asks at each start.`,
  async run(invocation) {
    const { given, io, output, look } = invocation;
    const words = folderWordsOf(look.language);
    const { root, acts } = await folderIn(invocation, given.places[0]);
    if (acts.length === 0) throw new UsageError(words.nothingHere(root));
    output.note(rowsText(questionRows(root, acts, words), look));
    if (!hasPerson(io)) throw new PersonNeeded(words.needsTerminal);
    if (!(await askYes(io, words.question, words.unchanged)))
      throw new PersonNeeded(words.unchanged);
    return keep(invocation, root, "yes", acts, words);
  },
};

export const foldersRefuse: Command = {
  name: "folders refuse",
  places: ["FOLDER?"],
  options: {},
  summary: "keep the tests and the servers of a project folder off",
  help: `FOLDER is the project (the folder you are in). Tasks there work without its servers, and its tests are no check. What the AI runs by itself
still goes by the rules. ${BRAND.command} folders withdraw takes it back.`,
  async run(invocation) {
    const words = folderWordsOf(invocation.look.language);
    const { root, acts } = await folderIn(invocation, invocation.given.places[0]);
    if (acts.length === 0) throw new UsageError(words.nothingHere(root));
    return keep(invocation, root, "no", acts, words);
  },
};

export const foldersWithdraw: Command = {
  name: "folders withdraw",
  places: ["FOLDER?"],
  options: {},
  summary: "take your answer for a folder back, so that the next task there asks again",
  help: "FOLDER is the project (the folder you are in). It can be one that is not there any more. Nothing in it is changed.",
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const words = folderWordsOf(look.language);
    const typed = resolve(io.cwd, given.places[0] ?? ".");
    const isThere = (await lookAt(typed))?.isDirectory() === true;
    // The project of a folder inside of it. The answer for one that has gone can be taken back too.
    const root = isThere ? (await projectAt(typed, io.env)).ref.root : typed;
    const withdrawn = await takeAnswerBack(kernel.appHome, root);
    output.result({ root, withdrawn }, () =>
      withdrawn ? words.takenBack(root) : words.hadNone(root),
    );
    return EXIT.success;
  },
};

async function folderIn(
  { io }: Invocation,
  typed: string | undefined,
): Promise<{ readonly root: string; readonly acts: readonly Act[] }> {
  const { root } = (await projectAt(resolve(io.cwd, typed ?? "."), io.env)).ref;
  return { root, acts: await actsOf(root) };
}

async function keep(
  { kernel, output }: Invocation,
  root: string,
  answer: Word,
  acts: readonly Act[],
  words: FolderWords,
): Promise<ExitCode> {
  await keepAnswer(kernel.appHome, { root, answer, acts });
  output.result({ root, answer, starts: acts.map(plain) }, () => words.kept(answer, root));
  return EXIT.success;
}

const plain = ({ kind, name, file, what }: Act) => ({ kind, name, file, what });

interface Stand extends Omit<Answered, "acts"> {
  /** What the answer was for. `is_same` is false when it is another one now, or is not there any more. */
  readonly starts: readonly (ReturnType<typeof plain> & { readonly is_same: boolean })[];
}

async function stand({ acts, ...answered }: Answered): Promise<Stand> {
  // intentionally ignored: a folder that has gone starts nothing
  const now = await actsOf(answered.root).catch(() => []);
  const isNow = (act: Act) =>
    now.some((one) => saidOf([{ ...answered, acts: [act] }], answered.root, one) !== null);
  return { ...answered, starts: acts.map((act) => ({ ...plain(act), is_same: isNow(act) })) };
}

function standText({ root, answer, decided_at, starts }: Stand, words: FolderWords, look: Look) {
  const paint = answer === "yes" ? look.good : look.warn;
  const acts = starts.map((one) => ({ ...one, sha256: "" }));
  const [folder, ...rows] = actRows(root, acts, {
    ...words,
    asTests: "",
    asOutside: "",
    asAddress: "",
  });
  const lines = rows.map(([name, text], at) => {
    const isSame = starts[at]?.is_same === true;
    return [name, isSame ? text : `${text}\n${words.changed}`] as const;
  });
  return [
    `${paint(words.answers[answer])}  ${look.quiet(localTime(decided_at))}`,
    rowsText([...(folder === undefined ? [] : [folder]), ...lines], look),
  ].join("\n");
}
