/**
 * The question about what a folder starts, and the place where its answer counts (plan §6.1, §6.2). The person is asked before a task begins, and
 * only when something of the folder would start without any question of its own: its tests, which the rules allow. Its servers stand in
 * the same question, and each of them still asks at its start. Where nobody sits, the tests do not run without an earlier yes, and the
 * receipt says so.
 */
import type { ProjectSetup } from "@harness/importers";
import { GOAL_TESTS } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import type { Approver, PermissionAnswer } from "@harness/tools";
import type { Language } from "../history/language.ts";
import type { Sitting } from "./approver.ts";
import { TESTS, testCommandOf, UNASKED } from "./checks.ts";
import { type FolderWords, folderWordsOf } from "./folder-words.ts";
import {
  type Act,
  actsOf,
  answersIn,
  isUnasked,
  keepAnswer,
  saidOf,
  type Word,
} from "./folders.ts";

type Checks = TaskContract["acceptance_checks"];

/** Why the tests of the folder may not run now, or null: they may, or the command is none of the folder. */
export type FolderGate = (
  target: string,
  answer: Pick<PermissionAnswer, "verdict" | "rule_id">,
  approver: Approver,
  signal: AbortSignal,
) => Promise<string | null>;

/** Lines of a question: a name and what it says. */
export type Rows = readonly (readonly [name: string, text: string])[];

/** What a folder starts, as the person reads it. Nothing is left out, whatever its length. */
export function actRows(root: string, acts: readonly Act[], words: FolderWords): Rows {
  return [
    [words.folder, root],
    ...acts.map(({ kind, name, file, what }) => {
      const label = kind === "server" ? words.server(name) : words.tests;
      const how =
        kind === "tests"
          ? words.asTests
          : /^https?:\/\//.test(what)
            ? words.asAddress
            : words.asOutside;
      const lines = kind === "server" ? [`${file}: ${what}`] : [`${file}: ${name}`, what];
      return [label, [...lines, how].filter((line) => line !== "").join("\n")] as const;
    }),
  ];
}

/** The tests that a contract has from the folder. One that the person has named is their own word, also when it is the same command. */
function testsIn(checks: Checks): string | null {
  const own = checks.find(({ check_id }) => check_id === TESTS || check_id === GOAL_TESTS);
  const isNamed = checks.some((one) => one !== own && one.target === own?.target);
  return own === undefined || isNamed ? null : own.target;
}

export interface AskFolder {
  readonly appHome: string;
  /** The project of the person, also when the task works in a copy of it. */
  readonly root: string;
  readonly mode: TaskContract["mode"];
  /** The checks that the task would have. */
  readonly checks: Checks;
  readonly sitting: Sitting | null;
  readonly language: Language | undefined;
  readonly signal: AbortSignal;
  readonly note: (text: string) => void;
}

/**
 * Asks once, before a task begins, when the tests of the folder would start and nothing else would ask. The answer is kept. What the person has
 * said, or null when it was not needed or nobody could be asked, or `left` when they went away without an answer.
 */
export async function askFolder(ask: AskFolder): Promise<Word | "left" | null> {
  const { appHome, root, mode, checks, sitting, signal, note } = ask;
  const words = folderWordsOf(ask.language);
  const acts = await actsOf(root);
  const tests = acts.find(({ kind }) => kind === "tests");
  if (tests === undefined) return null;
  const said = saidOf(await answersIn(appHome), root, tests);
  // In the mode `ask` every command that can change something is asked about, and a plan has no check.
  const isSilent = isUnasked(tests) && (mode === "accept_edits" || mode === "worktree");
  if (said !== null || !isSilent || testsIn(checks) !== tests.name) return said;
  const decide = sitting?.decide;
  if (decide === undefined) {
    note(words.notAsked(tests.name, root));
    return null;
  }
  const answer = await decide(
    { title: words.question, rows: questionRows(root, acts, words) },
    signal,
  );
  if (answer === null) return "left";
  const word = answer ? "yes" : "no";
  await keepAnswer(appHome, { root, answer: word, acts });
  return word;
}

export const questionRows = (root: string, acts: readonly Act[], words: FolderWords): Rows => [
  ...actRows(root, acts, words),
  [words.yes, words.ifYes],
  [words.no, words.ifNo],
];

/** The test command of the folder for a new contract. Null: it has none, or the person has said no to it. */
export async function testsFor(appHome: string, home: string, root = home): Promise<string | null> {
  const command = await testCommandOf(root);
  return command === null || (await isOff(appHome, home)) ? null : command;
}

/**
 * The tests that a task from the phone names as its check. Nobody sits at a terminal then, so those that need the word of the person are not named:
 * the run finds them by itself, and says that they did not run.
 */
export async function testsOfPhone(appHome: string, root: string): Promise<string | null> {
  const tests = (await actsOf(root)).find(({ kind }) => kind === "tests");
  if (tests === undefined) return null;
  const said = saidOf(await answersIn(appHome), root, tests);
  return said === "no" || (said === null && isUnasked(tests)) ? null : tests.name;
}

/** Whether the person has said no to the tests of this folder, as they are now. */
export async function isOff(appHome: string, root: string): Promise<boolean> {
  const tests = (await actsOf(root)).find(({ kind }) => kind === "tests");
  return tests !== undefined && saidOf(await answersIn(appHome), root, tests) === "no";
}

/** The checks of the task before, for the next one of the same conversation: without the tests of a folder that is off now. */
export const withoutTests = (checks: Checks): Checks =>
  checks.filter(({ check_id }) => check_id !== TESTS && check_id !== GOAL_TESTS);

/** What the person has said about the folder of a task. Every agent of the task has the same one. */
export interface FolderWord {
  readonly gate: FolderGate;
  /** They have said no to something that the folder starts. */
  readonly isOff: boolean;
  /** What the project says, without the servers that they have said no to. */
  readonly allowed: (setup: ProjectSetup) => ProjectSetup;
}

/** The folder that the person knows: a copy of a project is not another project. */
export async function homeOf(
  system: Pick<KernelClient, "call">,
  { session_id, project }: Pick<TaskContract, "session_id" | "project">,
): Promise<string> {
  const { repo_root } = await system.call("ledger.session_get", { session_id });
  return repo_root ?? project.root;
}

/**
 * What counts for a run of what its folder starts. It is read when the run begins, before a model has changed a file: what the model writes then
 * is its own work, and the sandbox holds it.
 */
export async function folderWord(given: {
  readonly appHome: string;
  readonly root: string;
  readonly contract: TaskContract;
  readonly language: Language | undefined;
}): Promise<FolderWord> {
  const { appHome, root, contract, language } = given;
  const { acceptance_checks } = contract;
  // intentionally ignored: a folder that has gone starts nothing, and then nothing of it has a yes
  const acts = await actsOf(root).catch((): readonly Act[] => []);
  const answered = await answersIn(appHome);
  const wordFor = (act: Act | undefined) =>
    act === undefined ? null : saidOf(answered, root, act);
  const off = new Set(
    acts.flatMap((act) => (act.kind === "server" && wordFor(act) === "no" ? [act.name] : [])),
  );
  const own = testsIn(acceptance_checks);
  const testsOfIt = (all: readonly Act[]) =>
    all.find(({ kind, name }) => kind === "tests" && name === own);
  // The task can work in a copy that was made from a commit, and other scripts can stand there than in the folder that the person has read.
  const { root: copy } = contract.project;
  // intentionally ignored: as above
  const inCopy = copy === root ? acts : await actsOf(copy).catch((): readonly Act[] => []);
  const [tests, starts] = [testsOfIt(acts), testsOfIt(inCopy)];
  const said =
    wordFor(tests) === "no"
      ? "no"
      : (wordFor(starts) ?? (starts === undefined ? null : saidOf(answered, copy, starts)));
  const asks = starts?.sha256 === tests?.sha256 ? root : copy;
  const [toPerson, toRecord] = [folderWordsOf(language), folderWordsOf("en")];
  let once: Promise<string | null> | null = null;
  const gate: FolderGate = async (target, { verdict, rule_id }, approver, signal) => {
    if (target !== own) return null;
    if (said === "no") return toRecord.saidNo;
    // Another rule than these is one of the person, and a question is asked anyway.
    const isSilent = verdict === "allow" && UNASKED[target] === rule_id;
    if (said === "yes" || !isSilent) return null;
    // Everybody who works on the task hears the one answer.
    once ??= approver
      .ask(
        {
          ...{ contract, tool: "this folder" },
          summary: [toPerson.mayTests(target), ...(starts?.what ? [starts.what] : [])].join("\n"),
          ...{ reason: toPerson.whyAsked, request: null, ring: null },
          ...{ answeredBy: "person", inKernel: false },
        },
        signal,
      )
      .then((given) =>
        given.yes ? null : `${toRecord.whyAsked} (${given.reason}). ${toRecord.how(asks)}`,
      );
    return once;
  };
  const allowed = (setup: ProjectSetup): ProjectSetup => ({
    ...setup,
    servers: setup.servers.filter(({ settings }) => !off.has(settings.name)),
  });
  return { gate, allowed, isOff: off.size > 0 || said === "no" };
}
