/**
 * Asks the person at the terminal short questions, one after the other. A question goes to stderr, so a result on stdout stays clean.
 * There is one reader for all of them: a line that is typed early answers the next question and is not lost.
 */
import { createInterface, type Interface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import type { Io } from "./io.ts";

/** So long after the first look everything that was typed before has come. */
const EARLY_MS = 60;

export class Person {
  readonly #io: Io;
  readonly #reader: Interface;
  readonly #lines: string[] = [];
  #isGone = false;
  #wake: () => void = () => undefined;

  constructor(io: Io) {
    this.#io = io;
    this.#reader = createInterface({ input: io.stdin, output: io.stderr, terminal: true });
    this.#reader.on("line", (line) => {
      this.#lines.push(line);
      this.#wake();
    });
    // A closed input and Ctrl-C are both an answer: nobody says yes any more.
    this.#reader.once("SIGINT", this.#leave);
    this.#reader.once("close", this.#leave);
    io.interrupted.addEventListener("abort", this.#leave, { once: true });
  }

  /** What was typed, or null when the person has gone or the signal says that nobody waits for the answer any more. */
  async line(question: string, signal?: AbortSignal): Promise<string | null> {
    const wake = () => this.#wake();
    signal?.addEventListener("abort", wake, { once: true });
    try {
      return await this.#next(question, signal);
    } finally {
      signal?.removeEventListener("abort", wake);
    }
  }

  async #next(question: string, signal: AbortSignal | undefined): Promise<string | null> {
    if (this.#isGone) this.#io.stderr.write(question);
    else {
      this.#reader.setPrompt(question);
      this.#reader.prompt();
    }
    while (this.#lines.length === 0 && !this.#isGone && signal?.aborted !== true) {
      await new Promise<void>((done) => {
        this.#wake = done;
      });
    }
    const line = this.#lines.shift();
    if (line === undefined) this.#io.stderr.write("\n");
    return line ?? null;
  }

  /** Only a clear word is a yes. "ν" and "ναι" are for a Greek keyboard. */
  async yes(question: string): Promise<boolean> {
    return isYes(await this.line(`${question} [y/N] `));
  }

  /**
   * The same for something that the person has seen only now. What was typed before was meant for something else, so it is thrown
   * away. Null: nobody has answered.
   */
  async yesToThis(question: string, signal: AbortSignal): Promise<boolean | null> {
    // The terminal keeps what is typed while nobody reads. It comes as soon as somebody does.
    await pause(EARLY_MS);
    // A half line too. A reader that has been closed takes nothing.
    if (!this.#isGone) this.#reader.write(null, { ctrl: true, name: "u" });
    this.#lines.length = 0;
    const typed = await this.line(`${question} [y/N] `, signal);
    return typed === null ? null : isYes(typed);
  }

  /** The person has closed the input or pressed Ctrl-C, and no line is left. */
  get hasLeft(): boolean {
    return this.#isGone && this.#lines.length === 0;
  }

  close(): void {
    this.#io.interrupted.removeEventListener("abort", this.#leave);
    this.#reader.close();
  }

  readonly #leave = (): void => {
    this.#isGone = true;
    this.#wake();
  };
}

const isYes = (typed: string | null): boolean => /^(?:y|yes|ν|ναι)$/i.test(typed?.trim() ?? "");

export async function askYes(io: Io, question: string): Promise<boolean> {
  const person = new Person(io);
  try {
    return await person.yes(question);
  } finally {
    person.close();
  }
}
