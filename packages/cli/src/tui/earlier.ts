/** Ctrl-R: what the person has typed before in this project, newest first, and what of it has the words of the line in it (extras 3). */
import type { KernelClient } from "@harness/protocol";
import { byForm } from "@harness/tools";
import { isNoTask } from "../runs.ts";
import { withoutMark } from "../work/reply.ts";

const MOST = 500;

/**
 * The goals of the project's tasks that a person has begun. What a model or the clock has asked for was typed by nobody. Words with a
 * credential in them do not come back to the screen, where somebody else can stand beside it. Neither do words with a bang before them, which
 * another surface takes: in this line they would run as a command. Which answer they were about counts only where they were said.
 */
export async function typedBefore(
  system: Pick<KernelClient, "call">,
  project_id: string,
): Promise<readonly string[]> {
  const { runs } = await system.call("run.list", { project_id, origin_id: "user", limit: MOST });
  return runs
    .filter((run) => run.parent_run_id === null && !isNoTask(run))
    .map(({ goal }) => withoutMark(goal))
    .filter((goal) => byForm(goal) === goal && !goal.startsWith("!"));
}

/** Without accents and without a difference between large and small letters. */
const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ς", "σ");

export class Earlier {
  readonly #typed: () => Promise<readonly string[]>;
  #words = "";
  #found: readonly string[] = [];
  #at = 0;
  /** What the last press has put into the line. */
  #shown: string | null = null;

  constructor(typed: () => Promise<readonly string[]>) {
    this.#typed = typed;
  }

  /** The next older one with these words, or null when there is none. The same key again goes further back as long as nobody has typed. */
  async next(line: string): Promise<{ readonly text: string | null; readonly say: string }> {
    if (line === this.#shown) this.#at += 1;
    else {
      const wanted = plain(line.trim());
      const all = [...new Set(await this.#typed())];
      this.#words = line.trim();
      this.#found = all.filter((text) => text !== line && plain(text).includes(wanted));
      this.#at = 0;
    }
    const about = this.#words === "" ? "" : ` with “${this.#words}”`;
    const text = this.#found[this.#at];
    if (text === undefined) {
      this.#at = Math.max(0, this.#found.length - 1);
      const none = this.#found.length === 0;
      if (none) this.#shown = null;
      return {
        text: null,
        say: none ? `nothing that you have typed here${about}` : `that was the oldest one${about}`,
      };
    }
    this.#shown = text;
    return {
      text,
      say: `${this.#at + 1} of ${this.#found.length}${about} · the same key goes back`,
    };
  }
}
