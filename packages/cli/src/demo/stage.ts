/** Runs a command of this program in this process, with a screen that can be read and a keyboard that types by itself. */
import { PassThrough, Writable } from "node:stream";
import type { ExitCode } from "../exit.ts";
import type { Io } from "../io.ts";
import { main } from "../main.ts";

class Paper extends Writable {
  text = "";
  onText: () => void = () => undefined;
  readonly isTTY: boolean;
  readonly columns: number;
  readonly #also: ((text: string) => void) | undefined;

  constructor(isTTY: boolean, columns: number, also?: (text: string) => void) {
    super({ decodeStrings: false });
    this.isTTY = isTTY;
    this.columns = columns;
    this.#also = also;
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    this.text += piece.toString();
    this.#also?.(piece.toString());
    this.onText();
    done();
  }
}

/**
 * Somebody who reads and then types: as soon as the words are on the screen, the line is typed. With a function they do something else first,
 * while the question stands there, and type what it returns. It gets everything that is on the screen.
 */
export type Reply = readonly [words: string, line: string | ((screen: string) => string)];

export interface Around {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  /** What comes through the pipe. With `isTerminal` a person types it. */
  readonly input?: string | Uint8Array;
  readonly isTerminal?: boolean;
  readonly columns?: number;
  /** Ctrl-C from outside. One that the person types in `replies` counts, too. */
  readonly interrupted?: AbortSignal;
  /** One after the other. */
  readonly replies?: readonly Reply[];
}

export interface Said {
  readonly exit: ExitCode;
  readonly out: string;
  readonly err: string;
  /** Both, in the order in which a person sees them. */
  readonly screen: string;
  /** The one JSON value of `--json`. */
  readonly json: () => unknown;
}

export async function cli(words: readonly string[], around: Around = {}): Promise<Said> {
  const { env = {}, input = "", isTerminal = false, columns = 80 } = around;
  const stdin = Object.assign(new PassThrough(), { isTTY: isTerminal });
  let screen = "";
  const show = (text: string) => {
    screen += text;
  };
  const stdout = new Paper(isTerminal, columns, show);
  const stderr = new Paper(isTerminal, columns, show);
  if (around.replies === undefined) stdin.end(input);
  else readsAndTypes(stderr, stdin, [...around.replies]);
  const typed = new AbortController();
  const io: Io = {
    stdin,
    stdout,
    stderr,
    env,
    cwd: around.cwd ?? process.cwd(),
    interrupted: AbortSignal.any([
      typed.signal,
      ...(around.interrupted ? [around.interrupted] : []),
    ]),
    interrupt: () => typed.abort(),
  };
  const exit = await main(words, io);
  return {
    exit,
    out: stdout.text,
    err: stderr.text,
    screen,
    json: () => JSON.parse(stdout.text),
  };
}

function readsAndTypes(screen: Paper, keys: PassThrough, replies: Reply[]): void {
  let seen = 0;
  screen.onText = () => {
    const [next] = replies;
    if (next === undefined) return;
    const at = screen.text.indexOf(next[0], seen);
    if (at < 0) return;
    seen = at + next[0].length;
    replies.shift();
    const line = typeof next[1] === "string" ? next[1] : next[1](screen.text);
    keys.write(`${line}\n`);
  };
}
