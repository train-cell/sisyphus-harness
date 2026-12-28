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
import { basename, dirname, join } from "node:path";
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
/** A git that waits for something, such as a disk that is away, holds up a run for so long and only once. */
const GIT_MS = 20_000;
const AT_ONCE = 16;
const NOT_WALKED: ReadonlySet<string> = new Set([".git", "node_modules"]);

export type Tree = ReadonlyMap<string, FileState>;

/** What is known of a file, and the signs of the system by which a change of it shows. Its number comes first. */
interface Known {
  readonly signs: string;
  readonly state: FileState;
  readonly ino: bigint;
  /** When the file was made, and when it was last another one: content, name or rights. In nanoseconds, by the disk. */
  readonly bornNs: bigint;
  readonly changedNs: bigint;
}

/** What a look had found, and when it was over. */
export interface Moment {
  readonly atNs: bigint;
  readonly numbers: ReadonlySet<bigint>;
  /** What decides which files git leaves out: its lists, and the folders of which it has named the files. */
  readonly rules: string;
}

const isGit = (part: string) => part.toLowerCase() === ".git";

export class WorkTree {
  readonly #root: string;
  readonly #copies: string;
  readonly #scratch: string;
  readonly #maxFiles: number;
  readonly #gitMs: number;
  #isGitAway = false;
  #known = new Map<string, Known>();
  #moment: Moment = { atNs: 0n, numbers: new Set(), rules: "" };
  /** The folders of which git has named the files in this look. */
  readonly #byGit = new Set<string>();

  /** For one look: whether each folder is a real one, and every folder above it. */
  readonly #straight = new Map<string, Promise<boolean>>();
  /** The repositories inside of the project that the last look left out, because they have too many files. */
  leftOut: readonly string[] = [];

  /** `scratch` is a private folder. This class makes one of its own in it. */
  constructor(root: string, scratch: string, maxFiles = MAX_FILES, gitMs = GIT_MS) {
    this.#root = root;
    this.#scratch = scratch;
    this.#copies = join(scratch, `files-${randomUUID()}`);
    this.#maxFiles = maxFiles;
    this.#gitMs = gitMs;
  }

  /**
   * Every file as it is now, or null when there are too many. Only files that changed since the last look are read. `named` are files that count
   * also when git ignores them, and `before` are those of an earlier look: git can ignore one since then, and it is not gone for that.
   */
  async look(named: readonly string[] = [], before: Iterable<string> = []): Promise<Tree | null> {
    const next = new Map<string, Known>();
    let count = 0;
    const folders = [""];
    const leftOut: string[] = [];
    this.#straight.clear();
    this.#byGit.clear();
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
    const isLeftOut = (path: string) => leftOut.some((folder) => path.startsWith(`${folder}/`));
    await this.#addNamed([...named, ...[...before].filter((path) => !isLeftOut(path))], next);
    this.leftOut = leftOut;
    return await this.#seen(next);
  }

  /** Only these files as they are now, for a project that has too many to look at all of them. */
  async lookAt(named: readonly string[]): Promise<Tree> {
    const next = new Map<string, Known>();
    this.#straight.clear();
    this.#byGit.clear();
    await this.#addNamed(named, next);
    this.leftOut = [];
    return await this.#seen(next);
  }

  /** The last look, for whoever compares a later one with it. */
  get moment(): Moment {
    return this.#moment;
  }

  /**
   * Whether this file, which the last look has found, was there at that moment already, although nobody saw it then. Git had left it out: what it
   * ignores changes with its lists, and a repository can go away. One that is older than that moment and has another name or content since then was
   * there only when they have changed. Else it came from outside of the project, or from another place in it, and is new here.
   */
  wasThere(path: string, { atNs, numbers, rules }: Moment): boolean {
    const known = this.#known.get(path);
    if (known === undefined) return false;
    const { ino, bornNs, changedNs } = known;
    // Not every disk knows when a file was made, and then it says nothing or the time of the last change.
    if (changedNs < atNs) return true;
    return rules !== this.#moment.rules && bornNs > 0n && bornNs < atNs && !numbers.has(ino);
  }

  async #seen(next: Map<string, Known>): Promise<Tree> {
    this.#known = next;
    this.#moment = {
      atNs: await this.#nowNs(),
      numbers: new Set([...next.values()].map(({ ino }) => ino)),
      rules: JSON.stringify([
        [...this.#byGit].sort(),
        [...next]
          .filter(([path]) => basename(path) === ".gitignore")
          .map(([path, { state }]) => [path, state.sha256])
          .sort(),
      ]),
    };
    // In one order, whichever file was read first: a repository can have one file under two names, and the first one counts.
    const paths = [...next].map(([path, { state }]) => [path, state] as const);
    return new Map(paths.sort(([one], [other]) => (one < other ? -1 : 1)));
  }

  /** The time by the clock that stamps the files. It can be behind the one of the program, and move in steps. */
  async #nowNs(): Promise<bigint> {
    await mkdir(this.#copies, { recursive: true, mode: 0o700 });
    const now = join(this.#copies, `.now-${randomUUID()}`);
    await writeFile(now, "", { mode: 0o600 });
    const { ctimeNs } = await lstat(now, { bigint: true });
    await rm(now, { force: true });
    return ctimeNs;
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
    const there = new Set([...next.values()].map(({ ino }) => ino));
    for (const path of more) {
      const found = await this.#one(path);
      if (found === "repository" || found === null || there.has(found.ino)) continue;
      there.add(found.ino);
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
    const { ino, size, mtimeNs, ctimeNs: changedNs, birthtimeNs: bornNs } = found;
    const signs = [ino, size, mtimeNs, changedNs].join(":");
    const known = this.#known.get(path);
    if (known?.signs === signs) return known;
    const state = await this.#keep(path, found.isSymbolicLink(), size);
    return state === null ? null : { signs, state, ino, bornNs, changedNs };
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
    const listed = this.#isGitAway ? undefined : await gitFiles(folder, this.#gitMs);
    if (listed === "late") {
      this.#isGitAway = true;
      return this.#walk(top);
    }
    if (listed === null) return null;
    // A git further up that ignores this whole folder knows none of its files.
    if (listed === undefined || (listed.length === 0 && repository !== folder))
      return this.#walk(top);
    this.#byGit.add(top);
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
async function gitFiles(
  root: string,
  timeout: number,
): Promise<string[] | null | undefined | "late"> {
  const own = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  const env = { ...Object.fromEntries(own), GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  const args = ["-C", root, "-c", "core.fsmonitor=false", ...LIST];
  try {
    const { stdout } = await run("git", args, {
      env,
      maxBuffer: 64 << 20,
      timeout,
      killSignal: "SIGKILL",
    });
    return stdout.split("\0").filter((path) => path !== "");
  } catch (error) {
    if (systemCode(error) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return null;
    return (error as { killed?: unknown }).killed === true ? "late" : undefined;
  }
}
