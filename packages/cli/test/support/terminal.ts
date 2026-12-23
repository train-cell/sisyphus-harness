/** Runs the program in this process, with streams that a test can read. */
import { PassThrough, Writable } from "node:stream";
import type { ExitCode } from "../../src/exit.ts";
import type { Io } from "../../src/io.ts";
import { main } from "../../src/main.ts";

class Paper extends Writable {
  text = "";
  readonly isTTY: boolean;
  readonly columns: number;

  constructor(isTTY: boolean, columns: number) {
    super({ decodeStrings: false });
    this.isTTY = isTTY;
    this.columns = columns;
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    this.text += piece.toString();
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
  stdin.end(input);
  const [stdout, stderr] = [new Paper(isTerminal, columns), new Paper(isTerminal, columns)];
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
