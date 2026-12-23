/** Lines that a person types where the terminal itself edits them. Lines that come together are one message: they were pasted. */
import { openSync } from "node:fs";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { ReadStream } from "node:tty";

/** Nobody types two lines faster. */
export const TOGETHER_MS = 60;

type Input = Readable & { readonly isTTY?: boolean; setRawMode?: (isOn: boolean) => unknown };

export class LinesIn {
  readonly #input: Input;
  readonly #onText: (text: string) => void;
  readonly #onEnd: () => void;
  readonly #letters = new StringDecoder("utf8");
  #open = "";
  #lines: string[] = [];
  #timer: NodeJS.Timeout | null = null;

  constructor(input: Input, onText: (text: string) => void, onEnd: () => void) {
    [this.#input, this.#onText, this.#onEnd] = [input, onText, onEnd];
  }

  start(): void {
    this.#input.on("data", this.#take);
    this.#input.once("end", this.#end);
    this.#input.resume();
  }

  stop(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#input.off("data", this.#take);
    this.#input.off("end", this.#end);
    this.#input.pause();
  }

  /**
   * Takes away what was typed before now and not sent, and gives it. The terminal keeps half a line for itself and hands it over when it
   * stops editing, so for a moment it does. Null: it could not be had, so the next line may begin with it.
   */
  async withdraw(): Promise<string | null> {
    if (this.#input.isTTY !== true || this.#input.setRawMode === undefined) return "";
    let second: ReadStream;
    try {
      // On macOS nobody who reads already is told of what the terminal hands over. A reader that comes new finds it.
      second = new ReadStream(openSync("/dev/tty", "r"));
    } catch {
      // intentionally ignored: null says it
      return null;
    }
    second.on("data", this.#take);
    this.#input.setRawMode(true);
    await new Promise((done) => setTimeout(done, TOGETHER_MS));
    this.#input.setRawMode(false);
    second.destroy();
    const half = this.#open;
    this.#open = "";
    return half;
  }

  readonly #take = (piece: Buffer | string): void => {
    const text = typeof piece === "string" ? piece : this.#letters.write(piece);
    const lines = (this.#open + text).split(/\r\n|\r|\n/);
    this.#open = lines.pop() ?? "";
    if (lines.length === 0) return;
    this.#lines.push(...lines);
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(this.#hand, TOGETHER_MS);
  };

  readonly #hand = (): void => {
    this.#timer = null;
    const text = this.#lines.join("\n");
    this.#lines = [];
    this.#onText(text);
  };

  readonly #end = (): void => {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#hand();
    }
    this.#onEnd();
  };
}
