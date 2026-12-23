/** Runs the program in this process, with streams that a test can read. */
import { PassThrough, Writable } from "node:stream";
import type { ExitCode } from "../../src/exit.ts";
import type { Io } from "../../src/io.ts";
import { main } from "../../src/main.ts";

class Paper extends Writable {
  text = "";
  onText: () => void = () => undefined;
  readonly isTTY: boolean;
  readonly columns: number;

  constructor(isTTY: boolean, columns: number) {
    super({ decodeStrings: false });
    this.isTTY = isTTY;
    this.columns = columns;
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    this.text += piece.toString();
    this.onText();
    done();
  }
}

export interface Around {
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  /** What comes through the pipe. With `isTerminal` a person types it. */
  readonly input?: string;
  readonly isTerminal?: boolean;
  readonly columns?: number;
  readonly interrupted?: AbortSignal;
  /** Somebody who reads and then types: as soon as the words are on the screen, the line is typed. One after the other. */
  readonly replies?: readonly (readonly [words: string, line: string])[];
}

export interface Said {
  readonly exit: ExitCode;
  readonly out: string;
  readonly err: string;
  /** The one JSON value of `--json`. */
  readonly json: () => unknown;
}

export async function cli(words: readonly string[], around: Around = {}): Promise<Said> {
  const { env = {}, input = "", isTerminal = false, columns = 80 } = around;
  const stdin = Object.assign(new PassThrough(), { isTTY: isTerminal });
  const [stdout, stderr] = [new Paper(isTerminal, columns), new Paper(isTerminal, columns)];
  if (around.replies === undefined) stdin.end(input);
  else readsAndTypes(stderr, stdin, [...around.replies]);
  const io: Io = {
    stdin,
    stdout,
    stderr,
    env,
    cwd: around.cwd ?? process.cwd(),
    interrupted: around.interrupted ?? new AbortController().signal,
  };
  const exit = await main(words, io);
  return { exit, out: stdout.text, err: stderr.text, json: () => JSON.parse(stdout.text) };
}

function readsAndTypes(
  screen: Paper,
  keys: PassThrough,
  replies: (readonly [string, string])[],
): void {
  let seen = 0;
  screen.onText = () => {
    const [next] = replies;
    if (next === undefined) return;
    const at = screen.text.indexOf(next[0], seen);
    if (at < 0) return;
    seen = at + next[0].length;
    replies.shift();
    keys.write(`${next[1]}\n`);
  };
}
