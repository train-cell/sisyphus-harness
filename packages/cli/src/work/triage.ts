/**
 * What a failed check says in two lines, when fixed steps find its first failure (plan H8 "typed recipe"). It reads only what the check has
 * written and one file of the project. Whatever it does not know is said as without it.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { cook, failureText, firstFailure, RECIPES_FLAG } from "@harness/router";
import { type CommandEnd, type KernelAccess, wholeBlob } from "@harness/tools";

const MOST_OUTPUT = 512 << 10;
const MOST_FILE = 1 << 20;

export class Triage {
  readonly #kernel: Pick<KernelAccess, "blob">;
  readonly #root: string;
  #used = 0;

  constructor(kernel: Pick<KernelAccess, "blob">, root: string) {
    this.#kernel = kernel;
    this.#root = root;
  }

  /** How often it has changed what was said. */
  uses(): Readonly<Record<string, number>> {
    return this.#used === 0 ? {} : { [RECIPES_FLAG.flag_id]: this.#used };
  }

  async of({ stdout, stderr }: CommandEnd, signal: AbortSignal): Promise<string | null> {
    // Test programs disagree about which of the two is the right one for a failure.
    for (const stream of [stdout, stderr]) {
      if (stream.bytes === 0 || stream.bytes > MOST_OUTPUT) continue;
      const { bytes } = await wholeBlob(this.#kernel, stream.sha256, MOST_OUTPUT);
      const log = {
        text: bytes.toString("utf8"),
        root: this.#root,
        read: (path: string) => this.#read(path),
      };
      const cooked = await cook(firstFailure, log, signal);
      if (!cooked.isDone) continue;
      this.#used += 1;
      return failureText(cooked.output);
    }
    return null;
  }

  /** A link can lead out of the project, so the real place counts. */
  async #read(path: string): Promise<string | null> {
    try {
      const root = await realpath(this.#root);
      const place = await realpath(join(root, path));
      if (!place.startsWith(root + sep)) return null;
      const { size } = await stat(place);
      return size > MOST_FILE ? null : await readFile(place, "utf8");
    } catch {
      // intentionally ignored: a file that nobody can read is one that is not there, and then the whole output is said
      return null;
    }
  }
}
