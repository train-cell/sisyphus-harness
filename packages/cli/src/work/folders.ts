/**
 * The things of a project folder that act, and what the person has said about them (plan §6.1, Ring 2B). A project brings MCP servers
 * (`.mcp.json` and its two relatives) and a test command: the test script of `package.json` and its like run as a check of a run. Such a
 * folder is asked about once, at a terminal, with the things listed: yes, for these exact files, or no. An answer counts only while the
 * files are the ones that were read then. Without an answer nothing of the folder is used, and the run says so. Only `run` asks; the other
 * paths read the answer and never ask.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type FoundServer, type ProjectSetup, readProject, SERVER_FILES } from "@harness/importers";
import type { ServerSettings } from "@harness/mcp";
import { Person } from "../ask.ts";
import { hasPerson, type Io } from "../io.ts";
import { writePrivate } from "../private-file.ts";
import { testsOf } from "./checks.ts";

/** One file of the folder that makes something act. `lines` say what, one line each, for the person. */
export interface Acting {
  readonly path: string;
  readonly sha256: string;
  readonly lines: readonly string[];
  /** The test command, when this file names it. */
  readonly tests: string | null;
}

export type Answer = "yes" | "no";

export interface FolderRecord {
  readonly root: string;
  readonly answer: Answer;
  readonly decided_at: string;
  /** Relative path to the digest of the file as it was read. */
  readonly files: Readonly<Record<string, string>>;
}

export interface Decision {
  readonly acting: readonly Acting[];
  /** Null: nothing is decided for these exact files. */
  readonly answer: Answer | null;
  /** The setup that a run may use. Without a yes, no server of the folder. */
  readonly setup: ProjectSetup;
  /** What the person reads about it. */
  readonly notes: readonly string[];
}

const FILE = "folders.json";
const VERSION = 1;
const sha256 = (text: Buffer | string) => createHash("sha256").update(text).digest("hex");
const recordPath = (appHome: string) => join(appHome, "config", FILE);

/** What the folder makes act, with the digest of each file as it is now. Empty when nothing does. */
export async function actingIn(root: string, setup?: ProjectSetup): Promise<Acting[]> {
  const found = setup ?? (await readProject(root));
  const acting: Acting[] = [];
  for (const [path] of SERVER_FILES) {
    const servers = found.servers.filter((one) => one.path === path);
    if (servers.length === 0) continue;
    acting.push({
      path,
      sha256: await digestOf(root, path),
      lines: servers.map(lineOf),
      tests: null,
    });
  }
  const tests = await testsOf(root);
  if (tests !== null)
    acting.push({
      path: tests.file,
      sha256: await digestOf(root, tests.file),
      lines: [`the test command ${tests.command} runs: ${await scriptOf(root, tests.file)}`],
      tests: tests.command,
    });
  return acting;
}

const lineOf = ({ settings, path }: FoundServer): string =>
  `the MCP server ${settings.name} from ${path}: ${programOf(settings)}`;

const programOf = (settings: ServerSettings): string =>
  settings.kind === "stdio"
    ? JSON.stringify([settings.command, ...(settings.args ?? [])])
    : settings.url;

/** The script of a test command as far as the file says it in plain words: `scripts.test` of `package.json`. */
async function scriptOf(root: string, file: string): Promise<string> {
  if (file !== "package.json") return `what ${file} names`;
  const { scripts } = JSON.parse(await readFile(join(root, file), "utf8")) as {
    scripts?: { test?: unknown };
  };
  return JSON.stringify(scripts?.test ?? null);
}

async function digestOf(root: string, path: string): Promise<string> {
  return sha256(await readFile(join(root, path)));
}

/** The records of this person. A file that cannot be read decides nothing, so every folder is asked again. */
export async function recordsIn(appHome: string): Promise<readonly FolderRecord[]> {
  let text: string;
  try {
    text = await readFile(recordPath(appHome), "utf8");
  } catch {
    // intentionally ignored: no file means that nothing has been decided yet
    return [];
  }
  try {
    const file = JSON.parse(text) as { version?: unknown; folders?: unknown };
    if (file.version !== VERSION || !Array.isArray(file.folders)) return [];
    return file.folders as FolderRecord[];
  } catch {
    // intentionally ignored: a damaged file decides nothing
    return [];
  }
}

/** The answer that the person gave for exactly these files, or null when none fits. */
export function answerFor(
  records: readonly FolderRecord[],
  root: string,
  acting: readonly Acting[],
): Answer | null {
  const found = records.find((one) => one.root === root);
  if (found === undefined) return null;
  const files = Object.fromEntries(acting.map(({ path, sha256 }) => [path, sha256]));
  const same =
    Object.keys(found.files).length === acting.length &&
    Object.entries(files).every(([path, digest]) => found.files[path] === digest);
  return same ? found.answer : null;
}

/** Writes the answer for this folder. A new answer takes the place of the one before. */
export async function writeAnswer(
  appHome: string,
  root: string,
  acting: readonly Acting[],
  answer: Answer,
  now = new Date(),
): Promise<void> {
  const others = (await recordsIn(appHome)).filter((one) => one.root !== root);
  const files = Object.fromEntries(acting.map(({ path, sha256 }) => [path, sha256]));
  const folders = [...others, { root, answer, decided_at: now.toISOString(), files }];
  await writePrivate(
    recordPath(appHome),
    `${JSON.stringify({ version: VERSION, folders }, null, 2)}\n`,
  );
}

/** Takes the answer of a folder back. True when there was one. */
export async function withdrawAnswer(appHome: string, root: string): Promise<boolean> {
  const all = await recordsIn(appHome);
  if (!all.some((one) => one.root === root)) return false;
  const folders = all.filter((one) => one.root !== root);
  await writePrivate(
    recordPath(appHome),
    `${JSON.stringify({ version: VERSION, folders }, null, 2)}\n`,
  );
  return true;
}

/** Reads the answer and keeps what it allows. It never asks. */
export async function decisionIn(
  appHome: string,
  root: string,
  setup: ProjectSetup,
  person: boolean,
): Promise<Decision> {
  const acting = await actingIn(root, setup);
  if (acting.length === 0) return { acting, answer: null, setup, notes: [] };
  const answer = answerFor(await recordsIn(appHome), root, acting);
  const paths = acting.map(({ path }) => path).join(", ");
  if (answer === "yes")
    return {
      acting,
      answer,
      setup,
      notes: [
        `the things of this folder that act are used, because you said yes to these files: ${paths}`,
      ],
    };
  const why =
    answer === "no"
      ? "you said no"
      : person
        ? "the question was not answered"
        : "nobody is here to say yes to them";
  return {
    acting,
    answer,
    setup: { ...setup, servers: [] },
    notes: [`the things of this folder that act are not used, because ${why}: ${paths}`],
  };
}

/** The test command that a run of this folder may use: only with a yes for its files. */
export async function testCommandAllowed(appHome: string, root: string): Promise<string | null> {
  const acting = await actingIn(root);
  const tests = acting.find((one) => one.tests !== null);
  if (tests === undefined) return null;
  return answerFor(await recordsIn(appHome), root, acting) === "yes" ? tests.tests : null;
}

export const QUESTION = "Let the things of this folder that act run, for these exact files?";

/**
 * Asks the person once, with the things listed, when nothing is decided for these exact files and somebody sits at a terminal. A yes or a
 * no is kept; leaving the question keeps nothing.
 */
export async function askFolder(
  appHome: string,
  root: string,
  setup: ProjectSetup,
  io: Io,
  note: (text: string) => void,
): Promise<void> {
  if (!hasPerson(io)) return;
  const acting = await actingIn(root, setup);
  if (acting.length === 0 || answerFor(await recordsIn(appHome), root, acting) !== null) return;
  for (const { lines } of acting) for (const line of lines) note(line);
  const person = new Person(io);
  let yes: boolean | null;
  try {
    yes = await person.yesToThis(QUESTION, io.interrupted);
  } finally {
    person.close();
  }
  if (yes !== null) await writeAnswer(appHome, root, acting, yes ? "yes" : "no");
}
