/**
 * What changes while a session runs: the date, the state of git and files that somebody else touched (plan 7.3). Each piece
 * of news is a message at the end of the conversation. What has not changed is not said again.
 */
import type { Steering } from "@harness/runtime";
import type { GitState } from "../git.ts";

export interface Moment {
  /** The day, for example `2026-12-23`. */
  readonly date?: string;
  readonly git?: GitState | null;
  /** Files that changed since the model read them, and not by its own hand. */
  readonly changedFiles?: readonly string[];
}

const MOST_NAMES = 20;

export class Notices {
  #date: string | null = null;
  #git: string | null = null;

  /** The news since the last call, oldest kind first. Empty when nothing is new. */
  take(moment: Moment): string[] {
    const news: string[] = [];
    if (moment.date !== undefined && moment.date !== this.#date) {
      this.#date = moment.date;
      news.push(`Date: ${moment.date}`);
    }
    if (moment.git !== undefined) {
      const git =
        moment.git === null ? "Git: this folder is not a repository" : gitLine(moment.git);
      if (git !== this.#git) news.push(git);
      this.#git = git;
    }
    const files = moment.changedFiles ?? [];
    if (files.length > 0) {
      news.push(`Changed on disk since you read them, read again before you edit: ${names(files)}`);
    }
    // A branch or a file may have any name, also one that would end the frame.
    return news.map((text) => `<notice>\n${text.replace(/</g, "\\u003c")}\n</notice>`);
  }
}

function gitLine({ branch, head, changed }: GitState): string {
  const at = head === null ? "no commit yet" : `at ${head.slice(0, 12)}`;
  const files =
    changed.length === 0 ? "nothing changed" : `${changed.length} changed: ${names(changed)}`;
  return `Git: ${branch === null ? "no branch" : `branch ${branch}`}, ${at}, ${files}`;
}

function names(files: readonly string[]): string {
  const shown = files.slice(0, MOST_NAMES).map((file) => JSON.stringify(file));
  const more = files.length - shown.length;
  return more === 0 ? shown.join(", ") : `${shown.join(", ")} and ${more} more`;
}

/**
 * The news before the words of the user, through the one door by which the runtime takes messages in. News after the last
 * answer gives the model one more turn, as words of the user do: something has changed, and it has not seen it.
 */
export function withNotices(
  notices: Notices,
  look: () => Promise<Moment>,
  steering?: Steering,
): Steering {
  return async () => {
    const said = (await steering?.()) ?? [];
    return [...notices.take(await look()), ...said];
  };
}
