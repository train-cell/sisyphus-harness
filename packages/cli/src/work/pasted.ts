/**
 * Pictures that a person has given by hand (plan §13, M1.9): pasted in the terminal, or put into a message field of the Studio or of the phone.
 * Each one is made anew from its points before anybody keeps it, and lies in a small folder of its own in the home. A message names it with a mark,
 * and the run that reads the message finds the picture by the last word of the mark. So the words are the only thing that has to be sent.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ShownPicture } from "@harness/runtime";
import { preparePicture } from "@harness/tools";
import { writePrivate } from "../private-file.ts";

const FOLDER = "pasted";
/** After this time nobody sends such a message any more, and the run that has read it keeps the picture in its record. */
const KEPT_MS = 14 * 24 * 3_600_000;
/** The oldest ones go first, so that the folder never has more than about 120 MB. */
const MOST_KEPT = 200;

export interface Pasted {
  /** The beginning of the SHA-256 of the picture as it was made. */
  readonly id: string;
  readonly width: number;
  readonly height: number;
}

const ENDINGS = { "image/png": "png", "image/jpeg": "jpg" } as const;
const NAME = /^([0-9a-f]{12})-(\d{1,5})x(\d{1,5})\.(png|jpg)$/u;

/** What stands in the line while the person writes. */
export const markOf = (nth: number, { width, height }: Omit<Pasted, "id">): string =>
  `[picture ${nth}: ${width} × ${height}]`;

/** What goes out in its place. */
export const sentMarkOf = (nth: number, picture: Pasted): string =>
  `${markOf(nth, picture).slice(0, -1)} · ${picture.id}]`;

const SENT = /\[picture (\d{1,3}): \d{1,5} × \d{1,5} · ([0-9a-f]{12})\]/gu;

export interface NamedPicture {
  readonly nth: number;
  readonly id: string;
}

/** The pictures that the words name, each one once. */
export function pastedIn(words: string): readonly NamedPicture[] {
  const found = new Map<string, NamedPicture>();
  for (const [, nth, id = ""] of words.matchAll(SENT))
    if (!found.has(id)) found.set(id, { nth: Number(nth), id });
  return [...found.values()];
}

/**
 * The text of a file whose words go out as a part of a message, such as a command of the project. A mark in it is no word of the person, so it
 * names no picture of theirs, wherever the file has it from.
 */
export const withoutPictures = (text: string): string =>
  text.replace(SENT, (mark) => mark.replace(/ · [0-9a-f]{12}\]$/u, "]"));

/** Makes the picture anew and keeps it. It throws the words of the maker for something that is none, and nothing is kept then. */
export async function keepPasted(
  appHome: string,
  bytes: Uint8Array,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<Pasted> {
  const made = await preparePicture(bytes, signal);
  const id = createHash("sha256").update(made.bytes).digest("hex").slice(0, 12);
  const folder = join(appHome, FOLDER);
  const name = `${id}-${made.width}x${made.height}.${ENDINGS[made.mimeType]}`;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writePrivate(join(folder, name), made.bytes);
  await tidy(folder, now());
  return { id, width: made.width, height: made.height };
}

/** Null: it is not there any more, or never was. */
export async function readPasted(appHome: string, id: string): Promise<ShownPicture | null> {
  const folder = join(appHome, FOLDER);
  // intentionally ignored: without the folder nothing was ever pasted
  const names = await readdir(folder).catch((): string[] => []);
  for (const name of names) {
    const [, own, width, height, ending] = NAME.exec(name) ?? [];
    if (own !== id) continue;
    // intentionally ignored: it has gone in this moment, which is the same as gone
    const content = await readFile(join(folder, name)).catch(() => null);
    // Whoever has changed the file has made another picture of it, and this one is what the person gave.
    if (content === null || !createHash("sha256").update(content).digest("hex").startsWith(id))
      return null;
    const mimeType = ending === "png" ? "image/png" : "image/jpeg";
    return { content, mimeType, width: Number(width), height: Number(height) };
  }
  return null;
}

/** Each run looks whether one is too old, so that none stays only because nobody pastes anything more. */
export async function sweepPasted(appHome: string): Promise<void> {
  // intentionally ignored: without the folder nothing was ever pasted, and what cannot be taken away now is looked at again by the next run
  await tidy(join(appHome, FOLDER), Date.now()).catch(() => undefined);
}

/** Takes away what is old, and of the rest what is too much. A file with another name is not ours. */
async function tidy(folder: string, now: number): Promise<void> {
  const found: { readonly place: string; readonly at: number }[] = [];
  for (const name of await readdir(folder)) {
    if (!NAME.test(name)) continue;
    const place = join(folder, name);
    // intentionally ignored: another program of ours has taken it away in this moment
    const at = (await stat(place).catch(() => null))?.mtimeMs;
    if (at !== undefined) found.push({ place, at });
  }
  found.sort((one, other) => other.at - one.at);
  for (const [nth, { place, at }] of found.entries())
    if (nth >= MOST_KEPT || now - at > KEPT_MS) await rm(place, { force: true });
}
