/**
 * The conversations that the person has taken out of the lists (`sessions archive`). One small file per conversation in `config/archived` of
 * the app folder, called like its ID, as the names of conversations are. Nothing is deleted: the conversation and its runs stay where they
 * are, and `--back` takes the file away again. No model reads it.
 */
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "./private-file.ts";

/** An ID that is also the name of a file, and no hidden one: the rule of the names of conversations. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const folderOf = (appHome: string) => join(appHome, "config", "archived");

function placeOf(appHome: string, id: string): string {
  if (!ID.test(id)) throw new Error(`${id} is no ID of a conversation`);
  return join(folderOf(appHome), id);
}

/** The IDs of the conversations that are out of the lists. Whatever else lies in the folder is no conversation. */
export async function readArchived(appHome: string): Promise<ReadonlySet<string>> {
  // intentionally ignored: without the folder nothing has been taken out yet
  const files = await readdir(folderOf(appHome)).catch(() => []);
  return new Set(files.filter((id) => ID.test(id)));
}

/** Takes a conversation out of the lists. A conversation that is out already stays out. */
export const archiveConversation = (appHome: string, id: string): Promise<void> =>
  writePrivate(placeOf(appHome, id), `${new Date().toISOString()}\n`);

/** Puts a conversation back into the lists. One that was never taken out is put back too. */
export const restoreConversation = (appHome: string, id: string): Promise<void> =>
  rm(placeOf(appHome, id), { force: true });
