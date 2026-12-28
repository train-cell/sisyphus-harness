/**
 * All files of a project at one moment. A command does not say what it will change, so the files are looked at before it and
 * after it. Their content waits in a private folder meanwhile, as copies that share their blocks with the files where the disk can
 * do that. Only what really changed goes into the blob store.
 *
 * What git ignores is not looked at unless somebody names it, nor are links to folders followed. A repository inside of the project has a list
 * of its own, as git says nothing about its files. A folder without git, or one that the git around it ignores, is walked, without `node_modules`.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fs } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  CHANGED,
  type FileState,
  inPlace,
  look,
  MAX_KEPT_BYTES,
  sha256Of,
  systemCode,
} from "./files.ts";

/** Of a project with more files only those are looked at that a command names. A rewind says so. */
export const MAX_FILES = 20_000;
const AT_ONCE = 16;
const NOT_WALKED: ReadonlySet<string> = new Set([".git", "node_modules"]);

export type Tree = ReadonlyMap<string, FileState>;

/** What is known of a file, and the signs of the system by which a change of it shows. Its number comes first. */
type Known = { readonly signs: string; readonly state: FileState };

const isGit = (part: string) => part.toLowerCase() === ".git";

export class WorkTree {
  readonly #root: string;
  readonly #copies: string;
  readonly #scratch: string;
  readonly #maxFiles: number;
  #known = new Map<string, Known>();

  /** For one look: whether each folder is a real one, and every folder above it. */
  readonly #straight = new Map<string, Promise<boolean>>();
  /** The repositories inside of the project that the last look left out, because they have too many files. */
  leftOut: readonly string[] = [];

  /** `scratch` is a private folder. This class makes one of its own in it. */
  constructor(root: string, scratch: string, maxFiles = MAX_FILES) {
    this.#root = root;
    this.#scratch = scratch;
    this.#copies = join(scratch, `files-${randomUUID()}`);
    this.#maxFiles = maxFiles;
  }

  /**
   * Every file as it is now, or null when there are too many. Only files that changed since the last look are read. `named` are files that count
   * also when git ignores them.
   */
  async look(named: readonly string[] = []): Promise<Tree | null> {
    const next = new Map<string, Known>();
    let count = 0;
    const folders = [""];
    const leftOut: string[] = [];
    this.#straight.clear();
    // What is added here is visited too.
    for (const folder of folders) {
      const paths = await this.#paths(folder);
      if (paths === null || count + paths.length > this.#maxFiles) {
        if (folder === "") return null;
        // Git says `inside/` when the repository around it does not know the folder.
        leftOut.push(folder.replace(/\/$/, ""));
        continue;
      }
      count += paths.length;
      await mkdir(this.#copies, { recursive: true, mode: 0o700 });
      const waiting = paths[Symbol.iterator]();
      const work = async () => {
        for (const path of waiting) {
          const found = await this.#one(path);
          if (found === "repository") folders.push(path);
          else if (found !== null) next.set(path, found);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, work));
    }
    await this.#addNamed(named, next);
    this.leftOut = leftOut;
    return this.#seen(next);
  }

  /** Only these files as they are now, for a project that has too many to look at all of them. */
  async lookAt(named: readonly string[]): Promise<Tree> {
    const next = new Map<string, Known>();
    this.#straight.clear();
    await this.#addNamed(named, next);
    this.leftOut = [];
    return this.#seen(next);
  }

  #seen(next: Map<string, Known>): Tree {
    this.#known = next;
    // In one order, whichever file was read first: a repository can have one file under two names, and the first one counts.
    const paths = [...next].map(([path, { state }]) => [path, state] as const);
    return new Map(paths.sort(([one], [other]) => (one < other ? -1 : 1)));
  }

  /** The content of a state that a look has seen, or null when it was not kept. */
  async content(state: FileState): Promise<Buffer | null> {
    try {
      return await readFile(join(this.#copies, state.sha256));
    } catch (error) {
      if (systemCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  async close(): Promise<void> {
    await rm(this.#copies, { recursive: true, force: true });
    // intentionally ignored: the folder stays when another call of the run still has copies in it
    await rmdir(this.#scratch).catch(() => undefined);
  }

  /** A disk that takes `a.txt` and `A.txt` for one name would have the file twice, so what has the same number is the same file. */
  async #addNamed(named: readonly string[], next: Map<string, Known>): Promise<void> {
    const more = named.filter((path) => !next.has(path) && !path.split("/").some(isGit));
    if (more.length === 0) return;
    await mkdir(this.#copies, { recursive: true, mode: 0o700 });
    const numberOf = ({ signs }: Known) => signs.slice(0, signs.indexOf(":"));
    const there = new Set([...next.values()].map(numberOf));
    for (const path of more) {
      const found = await this.#one(path);
      if (found === "repository" || found === null || there.has(numberOf(found))) continue;
      there.add(numberOf(found));
      next.set(path, found);
    }
  }

  async #one(path: string): Promise<Known | "repository" | null> {
    if (!(await this.#isStraight(dirname(path)))) return null;
    const absolute = join(this.#root, path);
    const found = await lstat(absolute, { bigint: true }).catch(() => null); // intentionally ignored: then there is no file
    // Git names the folder of a repository inside of this one, and not what is in it.
    if (found?.isDirectory()) return (await hasGit(absolute)) ? "repository" : null;
    if (found === null || !(found.isFile() || found.isSymbolicLink())) return null;
    const { ino, size, mtimeNs, ctimeNs } = found;
    const signs = [ino, size, mtimeNs, ctimeNs].join(":");
    const known = this.#known.get(path);
    if (known?.signs === signs) return known;
    const state = await this.#keep(path, found.isSymbolicLink(), size);
    return state === null ? null : { signs, state };
  }

  /** Git goes on to list the files of a folder that a link has replaced. What is behind the link is another file. */
  #isStraight(folder: string): Promise<boolean> {
    if (folder === ".") return Promise.resolve(true);
    const known = this.#straight.get(folder);
    if (known !== undefined) return known;
    const isFolder = lstat(join(this.#root, folder)).then(
      (found) => found.isDirectory(),
      () => false, // intentionally ignored: then there are no files in it
    );
    const asked = Promise.all([this.#isStraight(dirname(folder)), isFolder]).then((all) =>
      all.every(Boolean),
    );
    this.#straight.set(folder, asked);
    return asked;
  }

  /**
   * The copy is made first and read afterwards, so the digest is the one of the copy also when somebody writes meanwhile. It is made through
   * the folder of the file: a folder that is a link by now leads to a file of somebody else, and a rewind would bring that into the project.
   */
  async #keep(path: string, isLink: boolean, size: bigint): Promise<FileState | null> {
    if (isLink || size > BigInt(MAX_KEPT_BYTES)) {
      const seen = await look(this.#root, path);
      if (seen?.content != null) {
        await writeFile(join(this.#copies, seen.state.sha256), seen.content, { mode: 0o600 });
      }
      return seen?.state ?? null;
    }
    const copy = join(this.#copies, `.${randomUUID()}`);
    try {
      const mode = await inPlace(this.#root, path, async (file) => {
        // It stays open, so on Linux the copy is of this file, also when a link has its name a moment later. On macOS `file` follows no link.
        const opened = await open(file, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
        try {
          const found = await opened.stat();
          if (!found.isFile()) return null;
          const source = process.platform === "linux" ? `/proc/self/fd/${opened.fd}` : file;
          await copyFile(source, copy, fs.COPYFILE_FICLONE);
          return found.mode;
        } finally {
          await opened.close();
        }
      });
      if (mode === null) return (await look(this.#root, path))?.state ?? null;
      await chmod(copy, 0o600);
      const content = await readFile(copy);
      const sha256 = sha256Of(content);
      await rename(copy, join(this.#copies, sha256));
      return { kind: "file", sha256, mode: mode & 0o7777, bytes: content.length };
    } catch (error) {
      await rm(copy, { force: true });
      // A file that may not be read, or that went away. The slower look says which.
      if (["EACCES", "EPERM", "ENOENT", CHANGED].includes(systemCode(error))) {
        return (await look(this.#root, path))?.state ?? null;
      }
      throw error;
    }
  }

  /** The files of the project, or of a repository in it. Their paths begin in the project. */
  async #paths(top: string): Promise<string[] | null> {
    const folder = join(this.#root, top);
    const repository = await repositoryOf(folder);
    if (repository === null) return this.#walk(top);
    const listed = await gitFiles(folder);
    if (listed === null) return null;
    // A git further up that ignores this whole folder knows none of its files.
    if (listed === undefined || (listed.length === 0 && repository !== folder))
      return this.#walk(top);
    return listed.map((path) => join(top, path)); // the folder of a repository loses the `/` at its end here
  }

  async #walk(top: string): Promise<string[] | null> {
    const paths: string[] = [];
    const folders = [top];
    for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
      const entries = await readdir(join(this.#root, folder), { withFileTypes: true }).catch(
        () => [], // intentionally ignored: a folder that may not be read has no files that a command of this user could change
      );
      for (const entry of entries) {
        const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
        if (!entry.isDirectory()) paths.push(path);
        else if (!NOT_WALKED.has(entry.name)) folders.push(path);
      }
      if (paths.length > this.#maxFiles) return null;
    }
    return paths;
  }
}

const hasGit = (folder: string): Promise<boolean> =>
  lstat(join(folder, ".git")).then(
    () => true,
    () => false, // intentionally ignored: then it is not here
  );

/** The folder with the `.git` that says what is in this one, or null. */
async function repositoryOf(root: string): Promise<string | null> {
  for (let folder = root; ; folder = dirname(folder)) {
    if (await hasGit(folder)) return folder;
    if (folder === dirname(folder)) return null;
  }
}

const run = promisify(execFile);
const LIST = "ls-files -z --cached --others --exclude-standard --deduplicate".split(" ");

/**
 * The files that git knows or would add. Null: too many. Undefined: git cannot say. It takes no lock and starts no program that the
 * settings of the repository name; a filter runs only when git reads content, and this reads none.
 */
async function gitFiles(root: string): Promise<string[] | null | undefined> {
  const own = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  const env = { ...Object.fromEntries(own), GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  const args = ["-C", root, "-c", "core.fsmonitor=false", ...LIST];
  try {
    const { stdout } = await run("git", args, { env, maxBuffer: 64 << 20 });
    return stdout.split("\0").filter((path) => path !== "");
  } catch (error) {
    return systemCode(error) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? null : undefined;
  }
}
