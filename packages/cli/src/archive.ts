/**
 * The conversations that the person has taken out of the lists (`sessions archive`). One small file per conversation in `config/archived` of
 * the app folder, called like its ID, as the names of conversations are, and in it the time at which it was taken out. Nothing is deleted:
 * the conversation and its runs stay where they are, and `--back` takes the file away again. No model reads it.
 */
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "./private-file.ts";

/** An ID that is also the name of a file, and no hidden one: the rule of the names of conversations. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const folderOf = (appHome: string) => join(appHome, "config", "archived");

function placeOf(appHome: string, id: string): string {
  if (!ID.test(id)) throw new Error(`${id} is no ID of a conversation`);
  return join(folderOf(appHome), id);
}

/** From the ID of a conversation to the moment at which it was taken out, in milliseconds. */
export type TakenOut = ReadonlyMap<string, number>;

/**
 * Whatever else lies in the folder is no conversation. A file that names no time takes nothing out: rather a conversation too many in the list
 * than one that nobody finds.
 */
export async function readTakenOut(appHome: string): Promise<TakenOut> {
  const folder = folderOf(appHome);
  // intentionally ignored: without the folder nothing has been taken out yet
  const files = (await readdir(folder).catch(() => [])).filter((id) => ID.test(id));
  const found = await Promise.all(files.map(async (id) => [id, await timeAt(folder, id)] as const));
  return new Map(found.filter((one): one is readonly [string, number] => !Number.isNaN(one[1])));
}

const timeAt = async (folder: string, id: string): Promise<number> => {
  // intentionally ignored: it can have been put back a moment ago, and then it is in the lists
  const text = await readFile(join(folder, id), "utf8").catch(() => "");
  return Date.parse(text.trim());
};

/** Takes a conversation out of the lists. A conversation that is out already stays out. */
export const archiveConversation = (appHome: string, id: string): Promise<void> =>
  writePrivate(placeOf(appHome, id), `${new Date().toISOString()}\n`);

/** Puts a conversation back into the lists. One that was never taken out is put back too. */
export const restoreConversation = (appHome: string, id: string): Promise<void> =>
  rm(placeOf(appHome, id), { force: true });
