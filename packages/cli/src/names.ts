/**
 * The names that the person gives to conversations (`sessions name`, `/name`). Each is a small file in `config/names` of the app folder, called
 * like the ID of its conversation, so two programs can give names at the same moment. The record and the model never see one.
 */
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { visible } from "@harness/tools";
import { UsageError } from "./errors.ts";
import { writePrivate } from "./private-file.ts";

const MOST_LETTERS = 60;
/** More than any name of ours has, and little enough to read for each conversation. */
const MOST_BYTES = 1_000;
/** An ID that is also the name of a file, and no hidden one. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** From the ID of a conversation to its name. */
export type Names = ReadonlyMap<string, string>;

const folderOf = (appHome: string) => join(appHome, "config", "names");
/** Two names that a person takes for one are one: in other case, and without accents, as Greek capitals are written. */
export const sameAs = (name: string) => name.normalize("NFD").toLowerCase().replace(/\p{M}/gu, "");
/** The form in which words that a person takes for one are the same: in other case, and without accents. `sessions WORDS` compares by it. */
export const foldedWords = sameAs;

/** One line without signs that nobody sees. */
const cleaned = (words: string) => visible(words.normalize("NFC")).replace(/\s+/gu, " ").trim();

/** What a person has typed as a name. */
export function nameIn(words: string): string {
  const name = cleaned(words);
  if (name === "") throw new UsageError("a name has at least one letter that a person can see");
  if ([...name].length > MOST_LETTERS)
    throw new UsageError(`a name has at most ${MOST_LETTERS} letters`);
  if (name.startsWith("session-") || sameAs(name) === "last")
    throw new UsageError(`"${name}" would look like an ID: "last" and "session-…" are no names`);
  return name;
}

/** Whatever else lies in the folder, or cannot be read, is no name. */
export async function readNames(appHome: string): Promise<Names> {
  const folder = folderOf(appHome);
  // intentionally ignored: without the folder nobody has given a name yet
  const files = await readdir(folder).catch(() => []);
  const found = await Promise.all(
    files.filter((id) => ID.test(id)).map(async (id) => [id, await nameAt(join(folder, id))]),
  );
  return new Map(found.filter((one): one is [string, string] => one[1] !== null));
}

async function nameAt(place: string): Promise<string | null> {
  try {
    const { size } = await lstat(place).then((one) => (one.isFile() ? one : { size: Infinity }));
    if (size > MOST_BYTES) return null;
    return nameIn(await readFile(place, "utf8"));
  } catch {
    // intentionally ignored: a conversation without its name is still there by its ID
    return null;
  }
}

/** Gives a conversation its name, in the place of the one before. */
export async function giveName(appHome: string, id: string, words: string): Promise<string> {
  const name = nameIn(words);
  const other = idOfName(await readNames(appHome), name);
  if (other !== null && other !== id)
    throw new UsageError(`"${name}" is the name of ${other.slice(0, 20)} already`);
  await writePrivate(placeOf(appHome, id), `${name}\n`);
  return name;
}

export const takeName = (appHome: string, id: string): Promise<void> =>
  rm(placeOf(appHome, id), { force: true });

function placeOf(appHome: string, id: string): string {
  if (!ID.test(id)) throw new Error(`${id} is no ID of a conversation`);
  return join(folderOf(appHome), id);
}

const idOfName = (names: Names, typed: string): string | null =>
  [...names].find(([, name]) => sameAs(name) === sameAs(cleaned(typed)))?.[0] ?? null;

/** What stands for a conversation: its ID when `typed` is its name, or else what was typed, which may be the beginning of an ID. */
export async function idIn(appHome: string, typed: string): Promise<string> {
  return idOfName(await readNames(appHome), typed) ?? typed;
}
