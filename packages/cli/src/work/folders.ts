/**
 * What a project folder starts by itself, and what the person has said about it (plan §6.1, Ring 2B). A folder can bring MCP servers and a test
 * command, which is the check of a run. Who clones a project of somebody else has read neither. So the person says once what they want of
 * it: yes, as it is now, or no. The answer is for exactly these programs and scripts, and one that has changed since has none.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ProjectSetup, readProject } from "@harness/importers";
import type { ServerSettings } from "@harness/mcp";
import { ownSettings, writePrivate } from "../private-file.ts";
import { commandText } from "../show/question.ts";
import { testsOf, UNASKED } from "./checks.ts";

/** One thing that the folder starts. */
export interface Act {
  readonly kind: "server" | "tests";
  /** The name of the server, or the test command. */
  readonly name: string;
  /** The file of the project that says so. */
  readonly file: string;
  /** What starts, whole: the words of a program, an address, or the scripts behind the command. */
  readonly what: string;
  /** Of everything that a change of it would change. */
  readonly sha256: string;
}

export type Word = "yes" | "no";

export interface Answered {
  readonly root: string;
  readonly answer: Word;
  readonly decided_at: string;
  readonly acts: readonly Act[];
}

export const FOLDERS_FILE = "config/folders.json";
const VERSION = 1;
const MOST_BYTES = 4 << 20;
/** The scripts that a package manager runs for `test`, in this order. */
const SCRIPTS = ["pretest", "test", "posttest"];

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Everything that this folder starts, as its files are now. Nothing is started for it. */
export async function actsOf(root: string, setup?: ProjectSetup): Promise<readonly Act[]> {
  const { servers } = setup ?? (await readProject(root));
  const found: Act[] = servers.map(({ settings, path: file }) => ({
    ...{ kind: "server", name: settings.name, file },
    what: programOf(settings),
    sha256: digest(["server", file, settings]),
  }));
  const tests = await testsOf(root);
  if (tests === null) return found;
  const { command: name, file } = tests;
  const what = await scriptsIn(root, file);
  const sha256 = digest(["tests", name, what, await projectIn(root, file)]);
  return [...found, { kind: "tests", name, file, what, sha256 }];
}

/** How the project calls itself in the file that names its tests. Another project can come to lie in the same place, with the same command. */
async function projectIn(root: string, file: string): Promise<string | null> {
  const text = await readFile(join(root, file), "utf8");
  if (file === "package.json") return String((JSON.parse(text) as { name?: unknown }).name ?? "");
  const form = { "Cargo.toml": /^\s*name\s*=\s*(.+)$/m, "go.mod": /^\s*module\s+(\S+)/m }[file];
  return form?.exec(text)?.[1] ?? null;
}

function programOf(settings: ServerSettings): string {
  if (settings.kind === "http") return inALine(settings.url);
  const { command, args = [], env = {} } = settings;
  const line = commandText({ argv: [command, ...args] });
  // A variable can lead a program to other code, so it is a part of what the person reads.
  const added = Object.entries(env).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  return [line, ...added].join("\n");
}

/** What stands behind `npm test` and its relatives. The other commands say themselves what they start, and nobody can read a program from its name. */
async function scriptsIn(root: string, file: string): Promise<string> {
  if (file !== "package.json") return "";
  const { scripts } = JSON.parse(await readFile(join(root, file), "utf8")) as {
    readonly scripts: Readonly<Record<string, unknown>>;
  };
  const there = SCRIPTS.filter((name) => typeof scripts[name] === "string");
  return there.map((name) => `${name}: ${inALine(String(scripts[name]))}`).join("\n");
}

/** Each thing has a line of its own, so a text with a line break in it is written as JSON does: it must not look like the next thing. */
const inALine = (text: string): string => (/\p{Cc}/u.test(text) ? JSON.stringify(text) : text);

/** What the person has said about this one thing, as it is now. Null: they have not been asked, or it is another one since. */
export function saidOf(answered: readonly Answered[], root: string, act: Act): Word | null {
  const found = answered.find((one) => one.root === root);
  return found?.acts.some(({ sha256 }) => sha256 === act.sha256) === true ? found.answer : null;
}

/** Whether it would start without any question: the rules allow it, and no person is asked at its start. */
export const isUnasked = ({ kind, name }: Act): boolean =>
  kind === "tests" && Object.hasOwn(UNASKED, name);

/**
 * All answers of the person. A file that is damaged, or that somebody else could have written, answers nothing: then a folder is asked about
 * again, and until then nothing of it starts.
 */
export async function answersIn(appHome: string): Promise<readonly Answered[]> {
  let found: Readonly<Record<string, unknown>> | null;
  try {
    found = await ownSettings(appHome, FOLDERS_FILE, MOST_BYTES);
  } catch {
    return []; // intentionally ignored: no answer is the careful one, and the next one is written anew
  }
  if (found?.version !== VERSION || !Array.isArray(found.folders)) return [];
  return found.folders.filter(isAnswered);
}

function isAnswered(value: unknown): value is Answered {
  const { root, answer, decided_at, acts } = (value ?? {}) as Partial<Record<string, unknown>>;
  const isText = (one: unknown) => typeof one === "string";
  const isAct = (one: unknown) => {
    const { kind, name, file, what, sha256 } = (one ?? {}) as Partial<Record<string, unknown>>;
    return (kind === "server" || kind === "tests") && [name, file, what, sha256].every(isText);
  };
  return (
    isText(root) &&
    isText(decided_at) &&
    (answer === "yes" || answer === "no") &&
    Array.isArray(acts) &&
    acts.every(isAct)
  );
}

/** Keeps the answer for a folder, in the place of the one before. */
export async function keepAnswer(
  appHome: string,
  { root, answer, acts }: Pick<Answered, "root" | "answer" | "acts">,
): Promise<void> {
  const others = (await answersIn(appHome)).filter((one) => one.root !== root);
  const decided_at = new Date().toISOString();
  await write(appHome, [...others, { root, answer, decided_at, acts }]);
}

/** Takes the answer for a folder back. False: there was none. */
export async function takeAnswerBack(appHome: string, root: string): Promise<boolean> {
  const all = await answersIn(appHome);
  const others = all.filter((one) => one.root !== root);
  if (others.length === all.length) return false;
  await write(appHome, others);
  return true;
}

const write = (appHome: string, folders: readonly Answered[]): Promise<void> =>
  writePrivate(
    join(appHome, FOLDERS_FILE),
    `${JSON.stringify({ version: VERSION, folders }, null, 2)}\n`,
  );

/** What a person reads of one act. The digest says nothing to them. */
export const plainAct = ({ kind, name, file, what }: Act) => ({ kind, name, file, what });

/** An answer as it stands now. */
export interface Stand extends Omit<Answered, "acts"> {
  /** What the answer was for. `is_same` is false when it is another one now, or is not there any more. */
  readonly starts: readonly (ReturnType<typeof plainAct> & { readonly is_same: boolean })[];
}

export async function standOf({ acts, ...answered }: Answered): Promise<Stand> {
  // intentionally ignored: a folder that has gone starts nothing
  const now = await actsOf(answered.root).catch((): readonly Act[] => []);
  const isSame = ({ sha256 }: Act) => now.some((one) => one.sha256 === sha256);
  return { ...answered, starts: acts.map((act) => ({ ...plainAct(act), is_same: isSame(act) })) };
}
