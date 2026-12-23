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
  readonly timer: NodeJS.Timeout;
}

/** An answer has at most a sound of a minute in base64. */
const MOST_ANSWER = 64 * 1024 * 1024;

export class VoiceProgram {
  readonly #options: VoiceProgramOptions;
  readonly #waiting = new Map<string, Waiting>();
  #child: Child | undefined;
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
      // A program that hangs would keep the ones behind this request waiting too.
      const timer = setTimeout(
        () => this.#end(child, "it did not answer in time"),
        this.#options.deadlineMs ?? 360_000,
      );
      this.#waiting.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ ...members, id, op })}\n`);
    });
  }

  /** Ends the program. It removes its sounds before that. */
  async close(): Promise<void> {
    this.#isClosed = true;
    const child = this.#child;
    if (child === undefined) return;
    const ended = child.exitCode === null ? once(child, "exit") : Promise.resolve();
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 2_000);
    await ended;
    clearTimeout(timer);
  }

  #start(): Child {
    const [program, ...rest] = this.#options.command;
    const child = spawn(program, rest, {
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: "en_US.UTF-8",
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
    const { id, ok, error } = answer as Record<string, unknown>;
    const waiting = this.#waiting.get(String(id));
    if (waiting === undefined) return;
    this.#waiting.delete(String(id));
    clearTimeout(waiting.timer);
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
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const one of waiting) {
      clearTimeout(one.timer);
      one.reject(VoiceError.failed(why));
    }
    // SIGTERM lets it remove its sound. What a killed one leaves goes when the next one starts.
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      child.once("exit", () => clearTimeout(timer));
    }
  }
}
