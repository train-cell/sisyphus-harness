/**
 * What a command says (plan H12). The result goes to stdout, everything else to stderr. With `--json` stdout has one JSON value and
 * nothing more, unless the command answers again while it runs (`more`). With `--jsonl` one JSON value in each line, also when the
 * command fails.
 */
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import { visible } from "@harness/tools/text";
import { codeOf, messageOf } from "./cause.ts";
import { Interrupted, PluginRefused, Refused } from "./errors.ts";
import type { ExitCode } from "./exit.ts";
import { tellAt } from "./open-question.ts";
import { cells } from "./show/look.ts";
import { spoken } from "./show/spoken.ts";

/** The width of words that come in lines already, such as a refusal of the export. */
const NOTE_WIDTH = 80;

/** The words and their code. Words in lines keep their width; a sentence stays whole, because a command in it is there to be copied. */
function withCode(message: string, code: string): string {
  const last = message.slice(message.lastIndexOf("\n") + 1);
  const isInLines = last !== message;
  const isTooWide = cells(`${last} (${code})`) > NOTE_WIDTH;
  return `${message}${isInLines && isTooWide ? "\n" : " "}(${code})`;
}

export type Form = "human" | "json" | "jsonl";

/** Failures are pasted into reports, so they do not say how the home folder of the person is called. */
export function withoutHome(text: string, home: string | undefined): string {
  if (home === undefined || !home.startsWith("/") || home === "/") return text;
  let real = home;
  try {
    real = realpathSync(home);
  } catch {
    // intentionally ignored: a home that is not there has only the one name
  }
  return [real, home].reduce(
    (left, name) => left.replaceAll(`${name.replace(/\/$/, "")}/`, "~/"),
    text,
  );
}

/** The path of a folder, as a report may show it: below the home folder `~/` and the rest of it (`whole`), or `~/…` (`elided`). Any other folder is "a folder outside of the home". */
export function folderShown(
  folder: string,
  home: string | undefined,
  shape: "whole" | "elided",
): string {
  const outside = "a folder outside of the home";
  if (home === undefined || !isAbsolute(home) || !isAbsolute(folder)) return outside;
  const rest = relative(realOrSelf(home), realOrSelf(folder));
  if (rest === "") return "~";
  if (isAbsolute(rest) || rest === ".." || rest.startsWith(`..${sep}`)) return outside;
  return shape === "elided" ? "~/…" : `~/${rest}`;
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // intentionally ignored: a folder that is not there yet has only the name it was given
    return resolve(path);
  }
}

/** How a failure is told (`typed-keys.ts`). */
interface FailureWords {
  readonly told: (error: unknown) => string;
  readonly hide: (text: string) => string;
}
const AS_IT_IS: FailureWords = { told: messageOf, hide: (text) => text };

export class Output {
  readonly form: Form;
  readonly #stdout: Writable;
  readonly #stderr: Writable;
  readonly #home: string | undefined;
  /** A screen reader reads the lines for people. A piece of a text of the model is its own words, and stays as it is. */
  speaks = false;
  #hasResult = false;
  /** Whoever read the output has gone. That is no error of the command. */
  readonly closed = new AbortController();

  /** `home` is the home folder of the person. No failure names it, because failures are pasted into reports. */
  constructor(form: Form, stdout: Writable, stderr: Writable, home?: string) {
    this.#home = home;
    this.form = form;
    this.#stdout = stdout;
    this.#stderr = stderr;
    stdout.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") throw error;
      this.closed.abort();
    });
    // intentionally ignored: when nobody reads the messages for people, the command goes on without them
    stderr.on("error", () => undefined);
  }

  /** The one result. `human` is not asked for unless a person reads it. */
  result(value: unknown, human: () => string): void {
    if (this.#hasResult) throw new TypeError("a command has one result");
    this.#hasResult = true;
    if (this.form === "human") this.text(human());
    else this.#write(`${JSON.stringify(value)}\n`);
  }

  /** One of many values. With `--json` there are none, because the result says it all. */
  event(value: unknown): void {
    if (this.form === "jsonl") this.#write(`${JSON.stringify(value)}\n`);
  }

  /**
   * One more value after the result, for a command that answers again while it runs: `web --json --print-code` gives a code for each line
   * that is typed on its stdin. A person reads the notes on stderr, so nothing is written for one here.
   */
  more(value: unknown): void {
    if (this.form !== "human") this.#write(`${JSON.stringify(value)}\n`);
  }

  /** Lines for people on stdout. */
  text(text: string): void {
    if (this.form !== "human" || text === "") return;
    const said = this.#said(text);
    this.#write(said.endsWith("\n") ? said : `${said}\n`);
  }

  /** A piece of a line, for text that comes bit by bit. */
  piece(text: string): void {
    if (this.form === "human") this.#write(text);
  }

  /** Progress and hints, on stderr. */
  note(text: string): void {
    if (!this.#stderr.destroyed) tellAt(this.#stderr, this.#stderr, `${this.#said(text)}\n`);
  }

  readonly #said = (text: string): string => (this.speaks ? spoken(text) : text);

  /** Why the command failed. A program gets it as its one result. `words` keeps back what was typed and must not be seen again. */
  failure(error: unknown, exit: ExitCode, words: FailureWords = AS_IT_IS): void {
    const code = codeOf(error);
    const message = visible(withoutHome(words.told(error), this.#home));
    if (this.form !== "human" && !this.#hasResult) {
      this.#hasResult = true;
      // What a person reads on the screen beside it, such as each place that a check has found.
      const more = error instanceof Refused ? error.more : undefined;
      const facts = error instanceof PluginRefused ? { refused: code, ...error.facts } : {};
      const told = { error: { code, message, exit_code: exit, more }, ...facts };
      const plain = (_: string, value: unknown) =>
        typeof value === "string" ? withoutHome(words.hide(value), this.#home) : value;
      this.#write(`${JSON.stringify(told, plain)}\n`);
    }
    // Whoever has pressed Ctrl-C knows why it ended, and the words can end with a command to type.
    this.note(error instanceof Interrupted ? message : withCode(message, code));
  }

  /** Waits until everything is out: a program that ends early cuts what goes through a pipe. */
  async flush(): Promise<void> {
    for (const stream of [this.#stdout, this.#stderr]) {
      // A terminal that was closed stays a stream with an error, and what is left in it never goes out.
      if (stream.destroyed || stream.errored !== null || stream.writableLength === 0) continue;
      await new Promise<void>((done) => {
        stream.once("drain", done);
        stream.once("error", () => done());
        stream.once("close", done);
        // The last piece may have left between the two looks.
        stream.write("", () => done());
      });
    }
  }

  #write(text: string): void {
    if (this.closed.signal.aborted || this.#stdout.destroyed) return;
    tellAt(this.#stderr, this.#stdout, text);
  }
}
