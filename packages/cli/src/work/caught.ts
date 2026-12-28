/** What a run inside of another command says to a program: its one JSON value, which that command puts into its own. */
import { Writable } from "node:stream";

export class Caught extends Writable {
  #text = "";

  constructor() {
    super({ decodeStrings: false });
  }

  get value(): unknown {
    const text = this.#text.trim();
    return text === "" ? null : JSON.parse(text);
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    this.#text += piece.toString();
    done();
  }
}
