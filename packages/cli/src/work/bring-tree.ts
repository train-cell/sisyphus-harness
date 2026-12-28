/**
 * One folder or file of a project with everything in it, in the copy of the project (f-more-2 §2). Several folders at once, because one of
 * packages has fifty thousand files: `cp` of Node needs a minute for them and more. Nothing is ever written through a link.
 */
import { constants, type Dirent, type Stats } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readlink, symlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { isPrivateFile } from "@harness/importers";
import { codeOf, messageOf } from "../cause.ts";
import { isOfGit } from "./copy-names.ts";
import { canName, type Folders, movedLink, moveNames } from "./moved.ts";

/** So many folders at once. More of them wait for the disk only. */
const AT_ONCE = 8;
/** Folders of packages. What a package brings along is its own, also a key for a test: the rules of the program see it the same way. */
const OF_PACKAGES = /(?:^|\/)(?:node_modules|site-packages|vendor)\//u;

export interface Brought {
  /** Left out, because they have the names of files with keys. */
  readonly keys: readonly string[];
  /** What did not work, one text for each file or folder. */
  readonly failed: readonly string[];
}

export async function bringTree(
  folders: Folders,
  place: string,
  signal?: AbortSignal,
): Promise<Brought> {
  const tree = new Tree(folders, signal);
  await tree.take(place, await lstat(join(folders.from, place)));
  await tree.rest();
  return tree;
}

class Tree implements Brought {
  readonly keys: string[] = [];
  readonly failed: string[] = [];
  readonly #folders: Folders;
  readonly #signal: AbortSignal | undefined;
  /** Folders that are there and still empty. */
  readonly #waiting: string[] = [];
  /** Files in which the path of the project can stand. */
  readonly #named: string[] = [];

  constructor(folders: Folders, signal: AbortSignal | undefined) {
    this.#folders = folders;
    this.#signal = signal;
  }

  /** Whoever stops hears it when nobody writes any more, because the copy goes then. */
  async rest(): Promise<void> {
    const running = new Set<Promise<void>>();
    for (;;) {
      while (running.size < AT_ONCE && this.#signal?.aborted !== true) {
        const path = this.#waiting.pop();
        if (path === undefined) break;
        const work = this.#folder(path).finally(() => running.delete(work));
        running.add(work);
      }
      if (running.size === 0) break;
      await Promise.race(running);
    }
    this.#signal?.throwIfAborted();
    for (const path of this.#named) await this.#try(path, () => moveNames(this.#folders, path));
  }

  async #folder(path: string): Promise<void> {
    await this.#try(path, async () => {
      const inside = await readdir(join(this.#folders.from, path), { withFileTypes: true });
      for (const one of inside) {
        if (this.#signal?.aborted === true) return;
        const name = join(path, one.name);
        await this.#try(name, () => this.take(name, one));
      }
    });
  }

  /** One file that cannot be read takes nothing from the others. */
  async #try(path: string, act: () => Promise<void>): Promise<void> {
    try {
      await act();
    } catch (error) {
      this.failed.push(`${path}: ${messageOf(error)}`);
    }
  }

  async take(path: string, seen: Stats | Dirent): Promise<void> {
    // The one of a worktree or a submodule names the repository of the project, and git would work there.
    if (isOfGit(basename(path))) return;
    const [one, other] = [join(this.#folders.from, path), join(this.#folders.to, path)];
    if (seen.isDirectory()) {
      await makeFolder(one, other);
      this.#waiting.push(path);
    } else if (seen.isSymbolicLink())
      await unlessThere(async () => {
        const target = await readlink(one);
        await symlink(movedLink(this.#folders, target) ?? target, other);
      });
    else if (seen.isFile()) {
      if (isPrivateFile(path) && !OF_PACKAGES.test(path)) {
        this.keys.push(path);
        return;
      }
      const how = constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL;
      await unlessThere(() => copyFile(one, other, how));
      if (canName(one)) this.#named.push(path);
    }
    // The socket of a program that still works is nothing that can be copied.
  }
}

/** A folder with the rights of the first one. Its owner can always take it away again. */
async function makeFolder(one: string, other: string): Promise<void> {
  const { mode } = await lstat(one);
  await unlessThere(() => mkdir(other, { mode: (mode & 0o777) | 0o700 }));
  if (!(await lstat(other)).isDirectory()) throw new Error("it is no folder there");
}

/** What the commit has counts more than what the project has now. */
async function unlessThere(make: () => Promise<unknown>): Promise<void> {
  try {
    await make();
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
  }
}
