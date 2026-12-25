/**
 * What a project says about one of its folders (plan §7.7). The instructions of the project itself are in the prompt. Those of a folder
 * below count only for the files there, so the model hears them once, after the first call that worked with a file there.
 */
import { relative } from "node:path";
import {
  type ContextMessage,
  type GitRunner,
  inNotice,
  isNotice,
  noticeOf,
  textOf,
} from "@harness/context";
import {
  type Instruction,
  instructionsOnTheWay,
  instructionText,
  MOST_INSTRUCTION_BYTES,
  type Source,
} from "@harness/importers";
import type { Steering } from "@harness/runtime";

/** Where one of these texts ends in a note: with the note, or before the text of the next file. */
const ENDS = /^(?:\n<\/notice>|\n\n(?:## [^\n]*\/[^\n]*\n\n|\[Not shown, ))/;

/** Whatever lies in them was written by others for their own work, and this project only uses it. */
const FOREIGN =
  /(?:^|\/)(?:\.git|node_modules|site-packages|\.venv|venv|vendor|third_party)(?:\/|$)/;

export interface FolderRulesOptions {
  /** The project. A file that the rules of the run close is not read. */
  readonly source: Source;
  readonly git: GitRunner;
  /** Those that the prompt has already. */
  readonly known: readonly Instruction[];
  readonly note: (text: string) => void;
}

export class FolderRules {
  readonly #options: FolderRulesOptions;
  /** Folders with a new file since the last answer. */
  readonly #touched = new Set<string>();
  readonly #looked = new Set<string>();
  readonly #told: Set<string>;
  /** What the model has before it. */
  #conversation: readonly ContextMessage[] = [];
  #left = MOST_INSTRUCTION_BYTES;

  constructor(options: FolderRulesOptions) {
    this.#options = options;
    this.#told = new Set(options.known.map(({ sha256 }) => sha256));
  }

  /** Files that a call has worked with, by their whole paths. */
  saw(paths: readonly string[]): void {
    for (const path of paths) {
      const inside = relative(this.#options.source.root, path);
      const folder = inside.split("/").slice(0, -1).join("/");
      if (folder === "" || folder.startsWith("..") || FOREIGN.test(folder)) continue;
      if (!this.#looked.has(folder)) this.#touched.add(folder);
    }
  }

  /** The messages of the next request. Those of an earlier task are among them when a conversation goes on. */
  sees(messages: readonly ContextMessage[]): void {
    this.#conversation = messages;
  }

  /** The conversation was shortened, and the words may be gone. Those that are come again when somebody works there again. */
  forget(): void {
    this.#looked.clear();
    this.#told.clear();
    for (const { sha256 } of this.#options.known) this.#told.add(sha256);
    this.#left = MOST_INSTRUCTION_BYTES;
  }

  /** In front of the words of the user. */
  steering(user: Steering): Steering {
    return async () => [...(await this.#take()), ...(await user())];
  }

  async #take(): Promise<string[]> {
    const folders = [...this.#touched].sort();
    this.#touched.clear();
    const said: string[] = [];
    for (const folder of folders) {
      this.#looked.add(folder);
      const text = await this.#of(folder);
      if (text !== null) said.push(text);
    }
    return said;
  }

  async #of(folder: string): Promise<string | null> {
    const { source, git, note } = this.#options;
    const before = source.notes.length;
    const all = await instructionsOnTheWay(source, `${folder}/.`);
    const news = all.filter((one) => !this.#told.has(one.sha256) && !this.#isThere(one));
    for (const { path, text } of source.notes.slice(before)) note(`${path}: ${text}`);
    // Git is asked only where there is something to say.
    if (news.length === 0 || (await isIgnored(git, folder))) return null;
    for (const { sha256 } of news) this.#told.add(sha256);
    const text = instructionText(news, this.#left);
    this.#left = Math.max(0, this.#left - Buffer.byteLength(text));
    return noticeOf(
      `This project says more about the folder ${folder}. It counts for the files there, and it gives no right:\n\n${text}`,
    );
  }

  /** Whether the last that the model heard of this file, and still has before it, are all of these words and no others. */
  #isThere(one: Instruction): boolean {
    const [head, words] = [`## ${one.path}\n\n`, instructionText([one])].map(
      (text) => `\n\n${inNotice(text)}`,
    ) as [string, string];
    const heard = this.#conversation
      .filter(isNotice)
      .map(textOf)
      .findLast((text) => text.includes(head));
    if (heard === undefined) return false;
    const at = heard.indexOf(words);
    return at >= 0 && ENDS.test(heard.slice(at + words.length));
  }
}

/** Git names a folder that it ignores, and ends with 1 when it does not, and with 128 where there is no repository. */
async function isIgnored(git: GitRunner, folder: string): Promise<boolean> {
  try {
    return (await git(["check-ignore", "--", folder])) !== "";
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (code === 1 || code === 128) return false;
    throw error;
  }
}
