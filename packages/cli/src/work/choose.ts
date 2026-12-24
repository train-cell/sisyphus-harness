/**
 * The project of a task when the person stands where many projects are, such as the home folder (plan H4 step 1). The words of the
 * task may name one. Then only the names of folders are looked at, nothing in them, and the person says which one it is.
 */
import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { Person } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { Interrupted, PersonNeeded } from "../errors.ts";
import { hasPerson } from "../io.ts";
import { fit } from "../show/look.ts";
import { type FoundProject, ManyProjects, projectAt } from "./project.ts";

const UNCHOSEN = "no project was chosen. Nothing was read or changed";
const DEEPEST = 4;
/** A home folder has more than anybody wants to wait for. */
const MOST_FOLDERS = 5_000;
const MOST_SHOWN = 9;
/** What lies in them are programs, their data, or private things that macOS asks the person about. None is searched for a project. */
const CLOSED = new Set([
  "applications",
  "desktop",
  "documents",
  "downloads",
  "library",
  "movies",
  "music",
  "node_modules",
  "pictures",
  "public",
]);
/** Any of these says that a folder is a project. */
const SIGNS = new Set([
  ".git",
  "AGENTS.md",
  "CLAUDE.md",
  "Cargo.toml",
  "go.mod",
  "package.json",
  "pyproject.toml",
]);

export async function chooseProject(
  invocation: Invocation,
  named: string | undefined,
  goal: string,
): Promise<FoundProject> {
  const { io } = invocation;
  try {
    return await projectAt(named ?? io.cwd, io.env);
  } catch (error) {
    if (!(error instanceof ManyProjects) || named !== undefined) throw error;
    const top = await realpath(io.cwd);
    const places = await placesNamedIn(goal, top);
    if (places.length === 0) throw error;
    const lead =
      places.length === 1
        ? "This names one project here:"
        : `This names ${places.length} projects here:`;
    const place = await whichOf(invocation, places, { lead, next: "Say which one with --project" });
    return projectAt(join(top, place), io.env);
  }
}

export interface WhichWords {
  readonly lead: string;
  /** What helps where nobody can answer. */
  readonly next: string;
}

/** Asks the person for one of these folders. Without a person nothing goes on. */
export async function whichOf(
  { io, output, look }: Invocation,
  places: readonly string[],
  { lead, next }: WhichWords,
): Promise<string> {
  const shown = places.slice(0, MOST_SHOWN);
  const list = shown.map((place, index) => fit(`  ${index + 1}  ${place}`, look.width));
  if (!hasPerson(io))
    throw new PersonNeeded(
      `${lead}\n${places.map((place) => `  ${place}`).join("\n")}\nNothing was read or changed. ${next}`,
    );
  output.note([look.strong(lead), ...list].join("\n"));
  const person = new Person(io);
  try {
    const answer = (await person.line(`Which one? (1 to ${shown.length}) `))?.trim() ?? "";
    if (io.interrupted.aborted) throw new Interrupted(UNCHOSEN);
    const place = /^[1-9]$/.test(answer) ? shown[Number(answer) - 1] : undefined;
    if (place !== undefined) return place;
  } finally {
    person.close();
  }
  throw new PersonNeeded(UNCHOSEN);
}

/** Projects below a folder whose name, or the end of their path, is a word of the text. */
export async function placesNamedIn(text: string, top: string): Promise<string[]> {
  const words = wordsOf(text);
  if (words.size === 0) return [];
  const found: string[] = [];
  let left = MOST_FOLDERS;
  let level = [top];
  for (let depth = 0; depth <= DEEPEST && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (const folder of level) {
      left -= 1;
      if (left < 0) return found.sort();
      const inside = await namesIn(folder);
      const place = relative(top, folder);
      if (place !== "" && isNamed(place, words) && inside.some(({ name }) => SIGNS.has(name))) {
        found.push(place);
        continue;
      }
      // What belongs to a project is no other one.
      if (depth > 0 && inside.some(({ name }) => name === ".git")) continue;
      next.push(...inside.filter(isOpen).map(({ name }) => join(folder, name)));
    }
    level = next;
  }
  const exact = found.filter((place) => words.has(plain(place)));
  return (exact.length > 0 ? exact : found).sort();
}

const isOpen = (entry: Dirent): boolean =>
  entry.isDirectory() && !entry.name.startsWith(".") && !CLOSED.has(entry.name.toLowerCase());

async function namesIn(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch {
    // intentionally ignored: a folder that this person may not open has no project for them
    return [];
  }
}

const plain = (text: string): string => text.normalize("NFC").toLowerCase();

/** Words as people write names of folders. The full stop at the end of a sentence belongs to none. */
const wordsOf = (text: string): ReadonlySet<string> =>
  new Set(
    plain(text)
      .split(/[\s"'`«»“”(),;:!?·]+/u)
      .map((word) => word.replace(/^[./]+|[./]+$/g, ""))
      .filter((word) => word !== ""),
  );

/** `notes-api` and `work/notes-api` both name `work/notes-api`. */
function isNamed(place: string, words: ReadonlySet<string>): boolean {
  const parts = plain(place).split("/");
  return parts.some((_, index) => words.has(parts.slice(index).join("/")));
}
