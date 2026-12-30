/**
 * A folder whose files are read and never changed (plan §7.7). Everything that is left out has a note, so that nobody
 * believes that something was taken over when it was not.
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type Place, placeOf, readTextFile, sha256Of } from "@harness/tools";
import { isPrivateFile, withoutCredentials } from "./credentials.ts";

export interface Note {
  /** Below the folder. */
  readonly path: string;
  readonly text: string;
}

export interface Text {
  /** The real place: a link is followed as long as it stays in the folder. */
  readonly path: string;
  /** Without credentials. */
  readonly text: string;
  /** Of the file as it lies there. */
  readonly sha256: string;
}

export interface SourceOptions {
  /** The rules of a run: a file that they close is not read. A direct command of the person needs none. */
  readonly mayRead?: (place: Place) => Promise<boolean>;
  /** Whether a link to a folder counts as a folder. */
  readonly followsLinks?: boolean;
  /** For the folder of the program itself: before the first task of a person it is not there, so nothing is in it, and that is no fault. */
  readonly mayBeMissing?: boolean;
}

/** One text is a page or a few. A longer one was not written for a reader. */
const MOST_BYTES = 1 << 20;
const MOST_ENTRIES = 1_000;

export class Source {
  readonly root: string;
  readonly notes: Note[] = [];
  readonly #options: SourceOptions;

  constructor(root: string, options: SourceOptions = {}) {
    this.root = root;
    this.#options = options;
  }

  note(path: string, text: string): void {
    if (!this.notes.some((note) => note.path === path && note.text === text))
      this.notes.push({ path, text });
  }

  /** The text of a file. Null when there is none, or when it cannot be used; then there is a note. */
  async text(path: string): Promise<Text | null> {
    try {
      const place = await placeOf(this.root, path);
      // The words of a project may name any file, and what is read here goes to the model.
      if (isPrivateFile(path) || isPrivateFile(place.relative)) {
        this.note(path, "it holds credentials, so it was not read");
        return null;
      }
      if ((await sizeOf(place.absolute)) > MOST_BYTES) {
        this.note(path, `it is longer than ${MOST_BYTES >> 10} KiB and was left out`);
        return null;
      }
      if (this.#options.mayRead !== undefined && !(await this.#options.mayRead(place))) {
        this.note(path, "the rules of this run close it");
        return null;
      }
      const file = await readTextFile(place);
      if (file === null) return null;
      const { text, lines } = withoutCredentials(file.text);
      if (lines.length > 0) {
        const which = `${lines.length === 1 ? "line" : "lines"} ${lines.slice(0, 5).join(", ")}`;
        this.note(place.relative, `a credential was left out (${which})`);
      }
      return { path: place.relative, text, sha256: file.sha256 };
    } catch (error) {
      if (!this.#isNotThereYet(error))
        this.note(path, error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /** The names of the folders in a folder, sorted. Names with a dot in front belong to a program and not to a person. */
  async folders(path: string): Promise<string[]> {
    const entries = await this.#entries(path);
    const names: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) names.push(entry.name);
      else if (entry.isSymbolicLink()) {
        if (this.#options.followsLinks === true && (await this.#isFolder(`${path}/${entry.name}`)))
          names.push(entry.name);
        else this.note(`${path}/${entry.name}`, "a link was not followed");
      }
    }
    return names.sort();
  }

  /** The files below a folder, sorted, with their paths below it. */
  async files(path: string, depth: number): Promise<string[]> {
    const found: string[] = [];
    const walk = async (inside: string, left: number): Promise<void> => {
      for (const entry of await this.#entries(inside === "" ? path : `${path}/${inside}`)) {
        const name = inside === "" ? entry.name : `${inside}/${entry.name}`;
        if (entry.isFile()) found.push(name);
        else if (entry.isDirectory() && left > 0) await walk(name, left - 1);
        else this.note(`${path}/${name}`, "a link, or a folder too deep inside, was left out");
        if (found.length > MOST_ENTRIES) return;
      }
    };
    await walk("", depth);
    if (found.length > MOST_ENTRIES) {
      this.note(path, `it has more than ${MOST_ENTRIES} files. Only the first ones were looked at`);
      found.length = MOST_ENTRIES;
    }
    return found.sort();
  }

  async #entries(path: string) {
    try {
      const place = await placeOf(this.root, path);
      return await readdir(place.absolute, { withFileTypes: true });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const isNothing = code === "ENOENT" || code === "ENOTDIR" || code === "ERR_PATH_KIND";
      if (!isNothing && !this.#isNotThereYet(error))
        this.note(path, error instanceof Error ? error.message : String(error));
      return [];
    }
  }

  #isNotThereYet(error: unknown): boolean {
    const isRoot = (error as { code?: unknown }).code === "ERR_PROJECT_MISSING";
    return isRoot && this.#options.mayBeMissing === true;
  }

  async #isFolder(path: string): Promise<boolean> {
    try {
      const place = await placeOf(this.root, path);
      return (await stat(place.absolute)).isDirectory();
    } catch {
      // intentionally ignored: a link that leads out or nowhere is no folder; its caller writes the note
      return false;
    }
  }
}

const sizeOf = (path: string): Promise<number> =>
  stat(path).then(
    ({ size }) => size,
    () => 0, // whoever opens it says what is wrong
  );

export const digestOf = (text: string): string => sha256Of(text);
export const below = (...parts: string[]): string =>
  join(...parts)
    .split("\\")
    .join("/");
