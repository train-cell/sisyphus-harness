/**
 * Asks the person at the terminal short questions, one after the other. A question goes to stderr, so a result on stdout stays clean.
 * Only what is typed after a question answers it: words that came earlier were meant for something else, and nobody had seen the question.
 */
import { createInterface, type Interface } from "node:readline";
import { setImmediate as nextLook, setTimeout as pause } from "node:timers/promises";
import { Interrupted, PersonNeeded } from "./errors.ts";
import { hasPerson, type Io } from "./io.ts";
import { OpenQuestion } from "./open-question.ts";

/** So long after the first look everything that was typed before has come. */
const EARLY_MS = 60;
const YES = /^(?:y|yes|ν|ναι)$/i;
/** For a yes that counts from now on. */
const ALWAYS = /^(?:a|always|α|π|πάντα|παντα)$/iu;
/** To see every line before the answer. */
const ALL = /^(?:l|lines|λ|όλες|ολες)$/iu;

export class Person {
  readonly #io: Io;
  readonly #reader: Interface;
  readonly #lines: string[] = [];
  #isGone = false;
  /** The question that waits on the screen now. */
  #open: OpenQuestion | null = null;
  #wake: () => void = () => undefined;

  constructor(io: Io) {
    this.#io = io;
    this.#reader = createInterface({ input: io.stdin, output: io.stderr, terminal: true });
    this.#reader.on("line", (line) => {
      if (!this.#isGone) this.#lines.push(line);
      this.#over(true);
      this.#wake();
    });
    // The terminal gives the key to its reader and sends no signal, so without this the command would go on.
    this.#reader.on("SIGINT", () => {
      this.#lines.length = 0;
      this.#leave();
      io.interrupt?.();
    });
    // Nobody types into a closed input any more. A line that came before its end still counts.
    this.#reader.once("close", this.#leave);
    io.interrupted.addEventListener("abort", this.#leave, { once: true });
  }

  /** What was typed, or null when the person has gone or the signal says that nobody waits for the answer any more. */
  async line(question: string, signal?: AbortSignal): Promise<string | null> {
    await this.#forgetEarlier();
    const wake = () => this.#wake();
    signal?.addEventListener("abort", wake, { once: true });
    try {
      return await this.#next(question, signal);
    } finally {
      signal?.removeEventListener("abort", wake);
    }
  }

  async #next(question: string, signal: AbortSignal | undefined): Promise<string | null> {
    const { stderr, env } = this.#io;
    if (this.#isGone) stderr.write(`${question}\n`);
    else {
      this.#reader.setPrompt(question);
      this.#reader.prompt();
      this.#open = new OpenQuestion(stderr, this.#reader, env.TERM === "dumb");
    }
    while (this.#lines.length === 0 && !this.#isGone && signal?.aborted !== true) {
      await new Promise<void>((done) => {
        this.#wake = done;
      });
    }
    this.#over(false);
    return this.#lines.shift() ?? null;
  }

  /** What is told from here on stands below the question. An answer has ended its line, and nobody else has. */
  #over(isAnswered: boolean): void {
    const open = this.#open;
    this.#open = null;
    if (open === null) return;
    if (!isAnswered) this.#io.stderr.write("\n");
    open.end();
  }

  /** Only a clear word is a yes. "ν" and "ναι" are for a Greek keyboard. Null: nobody has answered. */
  async yesToThis(question: string, signal?: AbortSignal): Promise<boolean | null> {
    const typed = await this.line(`${question} [y/N] `, signal);
    return typed === null ? null : YES.test(typed.trim());
  }

  /** The same with a third answer, for whoever means more than this one time. "α" is the key of a on a Greek keyboard. */
  async yesOrAlways(question: string, signal?: AbortSignal): Promise<boolean | "always" | null> {
    const typed = await this.line(`${question} [y/N/a] `, signal);
    if (typed === null) return null;
    const said = typed.trim().normalize("NFC");
    return ALWAYS.test(said) ? "always" : YES.test(said);
  }

  /** The same, for a question of which only a part is on the screen. "λ" is the key of l on a Greek keyboard. */
  async yesOrAll(question: string, signal?: AbortSignal): Promise<boolean | "all" | null> {
    const typed = await this.line(`${question} [y/N/l] `, signal);
    if (typed === null) return null;
    const said = typed.trim().normalize("NFC");
    return ALL.test(said) ? "all" : YES.test(said);
  }

  async #forgetEarlier(): Promise<void> {
    // The terminal keeps what is typed while nobody reads. It comes as soon as somebody does, and on a busy computer the time can be over
    // before anybody has looked: the second wait lets the reader take what is there.
    await pause(EARLY_MS);
    await nextLook();
    // A half line too. The reader writes its line again then, and the question before this one must not stand there a second time. One that
    // has been closed takes nothing.
    if (!this.#isGone) {
      this.#reader.setPrompt("");
      this.#reader.write(null, { ctrl: true, name: "u" });
    }
    this.#lines.length = 0;
  }

  close(): void {
    this.#io.interrupted.removeEventListener("abort", this.#leave);
    this.#reader.close();
  }

  readonly #leave = (): void => {
    this.#isGone = true;
    this.#over(false);
    this.#wake();
  };
}

/**
 * One question about something that is on the screen. Ctrl-C ends the command, and `unchanged` says what that means here. Where nobody is, a
 * command says itself what to do instead. One that forgot it ends here too: no question waits for somebody who never comes (plan H12).
 */
export async function askYes(io: Io, question: string, unchanged: string): Promise<boolean> {
  if (!hasPerson(io)) throw new PersonNeeded(`nobody can be asked here: ${unchanged}`);
  const person = new Person(io);
  try {
    const yes = await person.yesToThis(question);
    if (io.interrupted.aborted) throw new Interrupted(unchanged);
    return yes === true;
  } finally {
    person.close();
  }
}
