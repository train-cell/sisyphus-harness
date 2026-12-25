/** Talks to `python -m harness_voice`: one line for a request, one line for its answer. It is started when it is needed. */
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { once } from "node:events";
import type { Readable, Writable } from "node:stream";

export interface VoiceProgramOptions {
  /** The whole command, for example `[".venv/bin/python", "-m", "harness_voice", "--app-home", home]`. */
  readonly command: readonly [string, ...string[]];
  readonly env?: Readonly<Record<string, string>>;
  readonly deadlineMs?: number;
}

/** `el` and `en` are for the person. */
export class VoiceError extends Error {
  readonly code: string;
  readonly el: string;
  readonly en: string;

  constructor(code: string, detail: string, el: string, en: string) {
    super(detail);
    this.name = "VoiceError";
    this.code = code;
    this.el = el;
    this.en = en;
  }

  static failed(detail: string): VoiceError {
    return new VoiceError(
      "ERR_VOICE_FAILED",
      detail,
      "Η φωνή δεν δουλεύει τώρα. Γράψε το μήνυμα.",
      "The voice does not work now. Please write the message.",
    );
  }
}

type Child = ChildProcessByStdio<Writable, Readable, null>;
interface Waiting {
  readonly resolve: (answer: Record<string, unknown>) => void;
  readonly reject: (error: VoiceError) => void;
}

/** Conversion and recognition have limits of their own in the program, and together they are shorter than this. */
const DEADLINE_MS = 420_000;
/** How long the program may take to end by itself, and then after SIGTERM. */
const LEAVE_MS = 2_000;
const GRACE_MS = 5_000;

/** An answer has at most a sound of a minute in base64. */
const MOST_ANSWER = 64 * 1024 * 1024;

export class VoiceProgram {
  readonly #options: VoiceProgramOptions;
  readonly #waiting = new Map<string, Waiting>();
  #child: Child | undefined;
  #timer: NodeJS.Timeout | undefined;
  #next = 1;
  #isClosed = false;

  constructor(options: VoiceProgramOptions) {
    this.#options = options;
  }

  ask(op: string, members: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
    if (this.#isClosed) return Promise.reject(VoiceError.failed("the voice was closed"));
    const child = this.#child ?? this.#start();
    const id = String(this.#next++);
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      if (this.#waiting.size === 1) this.#watch(child);
      child.stdin.write(`${JSON.stringify({ ...members, id, op })}\n`);
    });
  }

  /** Ends the program. It removes its sounds before that. One that does not listen is killed. */
  async close(): Promise<void> {
    this.#isClosed = true;
    const child = this.#child;
    if (child === undefined) return;
    const ended = once(child, "exit");
    child.stdin.end();
    const timers = [
      setTimeout(() => child.kill("SIGTERM"), LEAVE_MS),
      setTimeout(() => child.kill("SIGKILL"), LEAVE_MS + GRACE_MS),
    ];
    await ended;
    for (const timer of timers) clearTimeout(timer);
  }

  /** The program does one thing after the other, so the time runs only for the first one that waits. */
  #watch(child: Child): void {
    clearTimeout(this.#timer);
    if (this.#waiting.size === 0) return;
    this.#timer = setTimeout(
      () => this.#end(child, "it did not answer in time"),
      this.#options.deadlineMs ?? DEADLINE_MS,
    );
  }

  #start(): Child {
    const [program, ...rest] = this.#options.command;
    const child = spawn(program, rest, {
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: "en_US.UTF-8",
        // The folder of the program stays as it was installed.
        PYTHONDONTWRITEBYTECODE: "1",
        ...this.#options.env,
      },
    });
    this.#child = child;
    let kept: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      let rest = chunk;
      for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
        this.#take(child, Buffer.concat([...kept, rest.subarray(0, end)]).toString("utf8"));
        rest = rest.subarray(end + 1);
        kept = [];
        size = 0;
      }
      kept.push(rest);
      size += rest.length;
      if (size > MOST_ANSWER) this.#end(child, "the answer is too long");
    });
    child.stdin.on("error", () => undefined); // intentionally ignored: the exit below says it to everybody who waits
    child.once("error", () => this.#end(child, "the program does not start"));
    child.once("exit", () => this.#end(child, "the program ended"));
    return child;
  }

  #take(child: Child, line: string): void {
    let answer: unknown;
    try {
      answer = JSON.parse(line);
    } catch {
      this.#end(child, "the answer is no JSON");
      return;
    }
    if (answer === null || typeof answer !== "object") {
      this.#end(child, "the answer has another form");
      return;
    }
    const { id, ok, error } = answer as Record<string, unknown>;
    // Without a name it is the answer to a request that could not be read: the first one that waits.
    const name = id === null ? [...this.#waiting.keys()][0] : String(id);
    const waiting = name === undefined ? undefined : this.#waiting.get(name);
    if (name === undefined || waiting === undefined) return;
    this.#waiting.delete(name);
    this.#watch(child);
    if (ok !== null && typeof ok === "object") {
      waiting.resolve(ok as Record<string, unknown>);
      return;
    }
    const { code, detail, text_el, text_en } = (error ?? {}) as Record<string, unknown>;
    const isWhole = [code, detail, text_el, text_en].every((text) => typeof text === "string");
    waiting.reject(
      isWhole
        ? new VoiceError(code as string, detail as string, text_el as string, text_en as string)
        : VoiceError.failed("the answer has another form"),
    );
  }

  /** Gives up a program with everybody who waits for it. The next request starts a new one. */
  #end(child: Child, why: string): void {
    if (this.#child !== child) return;
    this.#child = undefined;
    clearTimeout(this.#timer);
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const one of waiting) one.reject(VoiceError.failed(why));
    // SIGTERM lets it remove its sound. What a killed one leaves goes when the next one starts.
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), GRACE_MS);
      child.once("exit", () => clearTimeout(timer));
    }
  }
}
