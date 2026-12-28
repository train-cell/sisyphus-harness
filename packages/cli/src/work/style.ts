/**
 * The form of the answers that the person has chosen (plan §14, M3.6): short, explaining, teaching, or a text of their own in `config/styles`. It
 * goes into the frame of the persona, so it stands below every rule and gives no right, and like the persona only a conversation with the
 * person has it. The choice is a small file in `config/chosen-styles`: one for each conversation, and `standard` for the others.
 */
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { oneLine } from "@harness/tools";
import { codeOf, messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { ONE_WORD } from "../one-word.ts";
import { writePrivate } from "../private-file.ts";
import {
  cleanPersona,
  cutPersona,
  framePersona,
  PERSONA_LIMIT,
  type PersonaFile,
  personaInside,
} from "./persona.ts";

export const STYLES_FOLDER = "config/styles";
const CHOSEN_FOLDER = "config/chosen-styles";
/** The place of the one for every conversation without its own. No ID of a conversation is this word. */
export const STANDARD_STYLE = `${CHOSEN_FOLDER}/standard`;
/** The most tokens of a style that a conversation reads: it goes along with every request. */
const LIMIT = 300;
const MOST_BYTES = 16 << 10;
const MOST_STYLES = 100;
/** An ID that is also the name of a file, and no hidden one: the rule of the names of conversations. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const BUILT_IN = {
  short: `Answer in at most five lines and begin with the result. No introduction, no repetition of the question, no summary at the end. A list only for three things or more. What has failed and what you did not check is said all the same, also when the answer gets longer by it.`,
  explaining: `Say the result first. Then say why: what you have looked at, what you have decided and what you have rejected, and what follows from it for the rest of the project. Explain a word of the trade where it stands for the first time.`,
  teaching: `The person wants to learn from this work. Say the result first. Then explain the idea behind it in small steps, with one small example out of their own project, and end with one thing that they could try by themselves. The work itself is done as they have asked: leave nothing of it to them unless they want that.`,
} as const;
/** No style, also where the standard is one. */
export const NO_STYLE = "none";

export interface Style {
  readonly name: string;
  readonly text: string;
}

const fileOf = (name: string): string => `${STYLES_FOLDER}/${name}.md`;

/** The words of a style, or null for `none`. */
export async function readStyle(appHome: string, name: string): Promise<Style | null> {
  if (name === NO_STYLE) return null;
  if (Object.hasOwn(BUILT_IN, name)) return { name, text: BUILT_IN[name as keyof typeof BUILT_IN] };
  if (!ONE_WORD.test(name))
    throw new UsageError(`"${oneLine(name, 60)}" is no name of a style: letters, digits, - and _`);
  const place = join(appHome, fileOf(name));
  try {
    const found = await stat(place);
    if (!found.isFile() || found.size > MOST_BYTES)
      throw new UsageError(`${fileOf(name)} is no file of at most ${MOST_BYTES >> 10} KiB`);
    const text = cleanPersona(await readFile(place, "utf8"));
    if (text === "") throw new UsageError(`${fileOf(name)} has no words`);
    return { name, text };
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
    throw new UsageError(`there is no style "${name}": it would be the file ${fileOf(name)}`);
  }
}

export interface KnownStyle {
  readonly name: string;
  /** The first line of its words, or why it cannot be chosen. */
  readonly says: string;
  readonly isBad: boolean;
}

export async function stylesOf(appHome: string): Promise<KnownStyle[]> {
  const files = await readdir(join(appHome, STYLES_FOLDER)).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return [];
    throw error;
  });
  const names = files.flatMap((file) => (file.endsWith(".md") ? [file.slice(0, -3)] : [])).sort();
  const own = names.slice(0, MOST_STYLES).map(async (name): Promise<KnownStyle> => {
    const said = oneLine(name, 60);
    if (name === NO_STYLE || Object.hasOwn(BUILT_IN, name))
      return { name: said, says: `${fileOf(said)}: a built in style has this name`, isBad: true };
    try {
      const { text = "" } = (await readStyle(appHome, name)) ?? {};
      return { name: said, says: oneLine(text.split("\n", 1)[0] ?? "", 100), isBad: false };
    } catch (error) {
      return { name: said, says: messageOf(error), isBad: true };
    }
  });
  return Promise.all(own);
}

/** Where a choice stands: with the ID of a conversation, or null for the standard. */
function placeOf(appHome: string, sessionId: string | null): string {
  if (sessionId === null) return join(appHome, STANDARD_STYLE);
  if (!ID.test(sessionId)) throw new UsageError(`${sessionId} is no ID of a conversation`);
  return join(appHome, CHOSEN_FOLDER, sessionId);
}

async function nameAt(place: string): Promise<string | null> {
  try {
    return (await readFile(place, "utf8")).trim();
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}

export interface ChosenStyle {
  readonly name: string;
  /** Said for this conversation, or for every one. */
  readonly isOwn: boolean;
}

/** The name that counts for a conversation. Null: one that has not begun yet. */
export async function chosenStyle(appHome: string, sessionId: string | null): Promise<ChosenStyle> {
  const own = sessionId === null ? null : await nameAt(placeOf(appHome, sessionId));
  if (own !== null) return { name: own, isOwn: true };
  return { name: (await nameAt(placeOf(appHome, null))) ?? NO_STYLE, isOwn: false };
}

export async function keepStyle(
  appHome: string,
  sessionId: string | null,
  name: string,
): Promise<void> {
  const place = placeOf(appHome, sessionId);
  // A conversation says "none" against a standard. The standard itself is only taken away.
  if (sessionId === null && name === NO_STYLE) await rm(place, { force: true });
  else await writePrivate(place, `${name}\n`);
}

/** A conversation that is a copy of another one begins with the choice of that one. */
export async function carryStyle(appHome: string, from: string, to: string): Promise<void> {
  const name = await nameAt(placeOf(appHome, from));
  if (name !== null) await keepStyle(appHome, to, name);
}

/**
 * What a run of the person reads. A file that has gone or cannot be read is said, and the task is done without it: the form of an answer is no
 * reason to refuse one. A run that a scheduled job has started has nobody to speak to.
 */
export async function styleFor(
  appHome: string,
  env: Readonly<Record<string, string | undefined>>,
  sessionId: string,
  note: (text: string) => void,
): Promise<Style | null> {
  if ((env.HARNESS_ORIGIN ?? "user") !== "user") return null;
  try {
    const { name } = await chosenStyle(appHome, sessionId);
    return await readStyle(appHome, name);
  } catch (error) {
    note(`the answers have no style now: ${messageOf(error)}`);
    return null;
  }
}

/** The persona and the style in their one frame, and what the person hears about it. Null when there is neither. */
export async function mannerOf(
  { persona, style }: { readonly persona: PersonaFile | undefined; readonly style: Style | null },
  count: (text: string) => Promise<number>,
): Promise<{ readonly text: string | null; readonly notes: readonly string[] }> {
  const notes: string[] = [];
  const read = await personaInside(persona ?? { kind: "none" }, count);
  if (read.kind === "unreadable") notes.push(read.reason);
  if (read.kind === "given" && read.cut)
    notes.push(
      `the persona has more than ${PERSONA_LIMIT.toLocaleString("en-US")} tokens for this model: the conversation reads only its first part`,
    );
  const said = read.kind === "given" ? read.text : null;
  if (style === null) return { text: said === null ? null : framePersona(said), notes };
  const form = await cutPersona(style.text, count, LIMIT);
  if (form.cut)
    notes.push(
      `the style "${style.name}" has more than ${LIMIT} tokens for this model: the conversation reads only its first part`,
    );
  return { text: framePersona(said, { name: style.name, text: form.text.trim() }), notes };
}
