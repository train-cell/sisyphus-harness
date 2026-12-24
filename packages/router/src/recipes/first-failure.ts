/**
 * The first failure in what a test program has said, with the line of the project where it broke (plan H8: "locate the first failing
 * assertion and its source without sending the entire log to a model"). What it does not know goes back as it came.
 */
import type { Recipe } from "./recipe.ts";

export interface TestLog {
  /** All that the program has written. */
  readonly text: string;
  /** Reads a file of the project by its relative path. Null: it is not there, or outside. */
  readonly read: (path: string, signal: AbortSignal) => Promise<string | null>;
  /** The folder in which the program ran, because some programs write whole paths. */
  readonly root: string;
}

export interface FirstFailure {
  readonly program: string;
  readonly test: string;
  readonly message: string;
  readonly file: string;
  readonly line: number;
  /** The line itself, without the spaces around it. */
  readonly source: string;
}

interface Found {
  readonly test: string;
  readonly message: string;
  readonly file: string;
  readonly line: number;
}

interface Program {
  readonly name: string;
  /** The line with which the first failure begins, and the name of the test in it. */
  readonly begin: RegExp;
  /** The line after which the next failure begins. */
  readonly next: RegExp;
  /** Text: why the place cannot be told for sure. */
  readonly find: (lines: readonly string[]) => Omit<Found, "test"> | string | null;
}

const MOST_BYTES = 512 * 1024;
/** No line that says where a test broke is longer, and no pattern has to walk through a longer one. */
const MOST_LINE = 1_000;
const MOST_LINES = 400;

type Place = Pick<Found, "file" | "line">;

function placeIn(lines: readonly string[], pattern: RegExp, last = false): Place | null {
  const found = lines.flatMap((line) => {
    const [, file, number] = pattern.exec(line) ?? [];
    return file === undefined || number === undefined ? [] : [{ file, line: Number(number) }];
  });
  return (last ? found.at(-1) : found[0]) ?? null;
}

const messageIn = (lines: readonly string[], pattern: RegExp): string | null =>
  lines.map((line) => pattern.exec(line)?.[1]?.trim()).find((text) => text) ?? null;

const both = (message: string | null, place: Place | null) =>
  message === null || place === null ? null : { message, ...place };

/** What a test has printed stands below its failure, and between two errors of one chain stands a sentence. */
const PRINTED = /^-{3,} Captured /;
const NEXT_ERROR =
  /^(?:During handling of the above exception, another|The above exception was the direct cause)/;

/** The error with which the test has ended. The ones before it were caught. */
function lastError(lines: readonly string[]): readonly string[] {
  const end = lines.findIndex((line) => PRINTED.test(line));
  const own = end < 0 ? lines : lines.slice(0, end);
  return own.slice(own.findLastIndex((line) => NEXT_ERROR.test(line)) + 1);
}

const SCRIPT = String.raw`((?:file:\/\/)?[^\s():]+\.[cm]?[jt]sx?)`;
const NODE_PLACE = new RegExp(String.raw`^test at ${SCRIPT}:(\d+):\d+$`);
const VITEST_PLACE = new RegExp(String.raw`^\s*❯ (?:\S+ )?${SCRIPT}:(\d+):\d+$`);
const STACK_PLACE = new RegExp(String.raw`^\s+at .*\(${SCRIPT}:(\d+):\d+\)`);

const PROGRAMS: readonly Program[] = [
  {
    name: "pytest",
    begin: /^_{3,} (\S.*?) _{3,}$/,
    next: /^_{3,} \S.* _{3,}$|^=+ /,
    // The last place is the test itself or what it called, and the first word after it is the error.
    find: (lines) => {
      const own = lastError(lines);
      return both(messageIn(own, /^E\s+(.+)$/), placeIn(own, /^([^\s:]+\.py):(\d+): \w/, true));
    },
  },
  {
    name: "vitest",
    begin: /^\s*FAIL\s+\S+\.[cm]?[jt]sx? > (.+)$/,
    next: /^\s*FAIL\s+\S/,
    find: (lines) => both(messageIn(lines, /^(\w*Error\b.*)$/), placeIn(lines, VITEST_PLACE)),
  },
  {
    name: "cargo",
    begin: /^---- (\S+) stdout ----$/,
    next: /^---- \S+ stdout ----$|^failures:$/,
    find: (lines) => {
      const panics = lines.filter((line) => /panicked at /.test(line));
      // One of them can have been caught, or can be of another thread.
      if (panics.length > 1) return "there is more than one panic in it";
      const at = lines.indexOf(panics[0] ?? "");
      const place = placeIn(lines.slice(at, at + 1), /panicked at (\S+\.rs):(\d+):\d+:$/);
      return at < 0 ? null : both(messageIn(lines.slice(at + 1), /^(\S.*)$/), place);
    },
  },
  {
    name: "node",
    begin: /^✖ failing tests:$/,
    next: /^ℹ /,
    // The place with the name is where the test begins. The stack says where it broke.
    find: (lines) => {
      const at = lines.findIndex((line) => NODE_PLACE.test(line));
      const rest = lines.slice(at + 1);
      const end = rest.findIndex((line) => NODE_PLACE.test(line));
      const mine = end < 0 ? rest : rest.slice(0, end);
      return at < 0 ? null : both(messageIn(mine, /^\s+(\S.*)$/), placeIn(mine, STACK_PLACE));
    },
  },
];

interface State {
  readonly log: TestLog;
  readonly lines: readonly string[];
  readonly program?: Program;
  readonly found?: Found;
  readonly source?: string;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: colours are controls
const COLOURS = /\u001b\[[\d;]*m/g;

export const firstFailure: Recipe<TestLog, State, FirstFailure> = {
  id: "first-failure",
  version: 1,
  mostMs: 2_000,
  begin: (log) =>
    log.text.length > MOST_BYTES
      ? "it says more than this recipe reads"
      : { log, lines: log.text.replaceAll(COLOURS, "").split(/\r?\n/) },
  steps: [
    {
      name: "the program",
      take(state) {
        // Two programs in one output: which one of them failed first is not a question for fixed steps.
        const known = PROGRAMS.filter(({ begin }) => state.lines.some((line) => fits(begin, line)));
        const [program, second] = known;
        if (program === undefined) return "no test program that it knows has said this";
        if (second !== undefined) return `${program.name} and ${second.name} are both in it`;
        return { ...state, program };
      },
    },
    { name: "the first failure", take: locate },
    { name: "the line of the project", take: lookUp },
  ],
  end({ program, found, source }) {
    if (program === undefined || found === undefined || source === undefined)
      return { why: "a step has left something out" };
    return { output: { program: program.name, ...found, source } };
  },
};

const fits = (pattern: RegExp, line: string): boolean =>
  line.length <= MOST_LINE && pattern.test(line);

function locate(state: State): State | string {
  const { lines, program, log } = state;
  if (program === undefined) return "the program is not known";
  const from = lines.findIndex((line) => fits(program.begin, line));
  const rest = lines.slice(from + 1, from + 1 + MOST_LINES);
  const end = rest.findIndex((line) => fits(program.next, line));
  const block = (end < 0 ? rest : rest.slice(0, end)).filter((line) => line.length <= MOST_LINE);
  const found = program.find(block);
  if (found === null) return `${program.name} did not say where it broke`;
  if (typeof found === "string") return found;
  const file = inProject(found.file, log.root);
  if (file === null) return "it broke outside of the project";
  const named = program.begin.exec(lines[from] ?? "")?.[1];
  const test =
    named ?? block.map((line) => /^✖ (.+?)(?: \([\d.]+m?s\))?$/.exec(line)?.[1]).find((one) => one);
  if (test === undefined) return `${program.name} did not name the test`;
  return { ...state, found: { ...found, file, test } };
}

/** The path below the project, or null. */
function inProject(file: string, root: string): string | null {
  const plain = file.startsWith("file://") ? decodeURIComponent(file.slice(7)) : file;
  const near = plain.startsWith(`${root}/`) ? plain.slice(root.length + 1) : plain;
  if (near.startsWith("/") || near.split("/").includes("..")) return null;
  return near.replace(/^\.\//, "");
}

async function lookUp(state: State, signal: AbortSignal): Promise<State | string> {
  const { found, log } = state;
  if (found === undefined) return "nothing was found";
  const text = await log.read(found.file, signal);
  if (text === null) return `${found.file} is not in the project`;
  const source = text.split(/\r?\n/)[found.line - 1]?.trim();
  if (source === undefined || source === "")
    return `${found.file} has nothing in line ${found.line}, so it is another version`;
  return { ...state, source };
}

/** For the model and the person, in two lines. */
export const failureText = ({ test, message, file, line, source }: FirstFailure): string =>
  `first failure: ${cut(test, 100)} at ${file}:${line}: ${cut(message, 180)}\n${line} | ${cut(source, 120)}`;

const cut = (text: string, most: number): string => {
  const signs = [...text];
  return signs.length <= most ? text : `${signs.slice(0, most - 1).join("")}…`;
};
