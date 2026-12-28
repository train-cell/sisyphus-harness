/** `$APP_HOME/config/copies.json`: what the owner has named for the copies of each project (f-more-2 §2). */
import { join, posix } from "node:path";
import { isPrivateFile } from "@harness/importers";
import { messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { ownSettings, writePrivate } from "../private-file.ts";
import { folderNamed } from "./named-folder.ts";

export const COPIES_FILE = "config/copies.json";
const MOST_BYTES = 1 << 20;
const MOST_PATHS = 50;

export type Env = Readonly<Record<string, string | undefined>>;

export interface Names {
  /** What the copies of this project get, each name as git writes it. */
  readonly names: readonly string[];
  /** What stands in the file for the other projects, as it stands there. */
  readonly others: Readonly<Record<string, unknown>>;
}

export async function readCopies(appHome: string, root: string, env: Env): Promise<Names> {
  const found = (await ownSettings(appHome, COPIES_FILE, MOST_BYTES)) ?? {};
  const names = new Set<string>();
  const others: Record<string, unknown> = {};
  const isHere = await folderNamed(root, env, COPIES_FILE);
  for (const [folder, listed] of Object.entries(found)) {
    if (!Array.isArray(listed) || !listed.every((name) => typeof name === "string"))
      throw new UsageError(`${COPIES_FILE} cannot be read: "${folder}" has no list of names`);
    const plain = listed.map((name) => inFile(name));
    if (await isHere(folder)) for (const name of plain) names.add(name);
    else others[folder] = listed;
  }
  return { names: [...names], others };
}

function inFile(name: string): string {
  try {
    return nameIn(name);
  } catch (error) {
    // Which of the many files it is, the person has to read as well.
    throw new UsageError(`${COPIES_FILE} cannot be read: ${messageOf(error)}`);
  }
}

/** A place inside of the project, as git writes it. */
export function nameIn(typed: string): string {
  const name = posix.normalize(typed.trim()).replace(/\/+$/u, "");
  const parts = name.split("/");
  if (name === "" || name === "." || posix.isAbsolute(name) || parts.includes(".."))
    throw new UsageError(`"${typed}" is no place inside of the project`);
  if (parts.some(isOfGit))
    throw new UsageError("what git keeps of a project is never copied by hand");
  if (isPrivateFile(name))
    throw new UsageError(
      `"${typed}" has the name of a file with keys, and a copy gets none. A command of a run could not read it either`,
    );
  return name;
}

export const isOfGit = (name: string): boolean => name.toLowerCase() === ".git";

export async function setCopies(
  appHome: string,
  root: string,
  names: readonly string[],
  env: Env,
): Promise<void> {
  if (names.length > MOST_PATHS)
    throw new UsageError(`a project has at most ${MOST_PATHS} such names`);
  const { others } = await readCopies(appHome, root, env);
  const next = names.length === 0 ? others : { ...others, [root]: [...names] };
  await writePrivate(join(appHome, COPIES_FILE), `${JSON.stringify(next, null, 2)}\n`);
}
