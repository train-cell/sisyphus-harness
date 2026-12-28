/** Paper in place of a terminal. A command of the command line writes on it, and the interface shows what it has written. */
import { PassThrough, Writable } from "node:stream";
import type { Given } from "../arguments.ts";
import type { Invocation } from "../command.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { type Form, Output } from "../output.ts";
import type { Look } from "../show/look.ts";
import { plainOf } from "./theme.ts";
import type { Tone } from "./view.ts";

export interface PaperOptions {
  readonly form: Form;
  readonly io: Pick<Io, "env">;
  readonly kernel: KernelDoor;
  readonly look: Look;
  readonly cwd: string;
  /** Stops the command, as Ctrl-C does. */
  readonly stop: AbortSignal;
  /** What the command says beside its result, line by line. */
  readonly onNote: (text: string, tone: Tone) => void;
}

const NOTHING_GIVEN: Given = {
  places: [],
  options: {},
  form: "human",
  plain: false,
  reader: false,
  noBanner: false,
  help: false,
};

export class Paper {
  readonly #options: PaperOptions;
  readonly #out = new Sheet();

  constructor(options: PaperOptions) {
    this.#options = options;
  }

  /** The result of the command. */
  get text(): string {
    return this.#out.text;
  }

  /** What the command is called with, and what it finds in its pipe. Nobody sits at its keyboard, because the keys belong to the interface. */
  invocation(given: Given = NOTHING_GIVEN, input = ""): Invocation {
    const { form, io, kernel, look, cwd, stop, onNote } = this.#options;
    let tone: Tone = "warn";
    const stderr = new Sheet((line) => {
      const text = plainOf(line);
      // This is how a command marks what is only good to know. What stands below the words of a line belongs to it.
      if (!text.startsWith("  ")) tone = text.startsWith("· ") ? "quiet" : "warn";
      onNote(text.replace(/^· /, ""), tone);
    });
    const stdin = new PassThrough();
    stdin.end(input);
    return {
      given,
      kernel,
      look,
      output: new Output(form, this.#out, stderr, io.env.HOME),
      io: { stdin, stdout: this.#out, stderr, env: io.env, cwd, interrupted: stop },
    };
  }
}

class Sheet extends Writable {
  text = "";
  readonly #onLine: ((line: string) => void) | null;
  #open = "";

  constructor(onLine: ((line: string) => void) | null = null) {
    super({ decodeStrings: false });
    this.#onLine = onLine;
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    const text = piece.toString();
    if (this.#onLine === null) this.text += text;
    else {
      const lines = (this.#open + text).split("\n");
      this.#open = lines.pop() ?? "";
      for (const line of lines) this.#onLine(line);
    }
    done();
  }
}
