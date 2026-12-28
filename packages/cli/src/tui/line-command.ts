/**
 * `$APP_HOME/config/line.json` (f-more-2 §3): a command of the person fills one line at the bottom of the interface, for example with the
 * state of a build. It is a program of theirs, as their own editor is: no model hears of it and it is in no record. So only this file can name
 * one, a file of its own that `config import` counts among what gives a right. A project cannot.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import process from "node:process";
import { oneLine } from "@harness/tools";
import { UsageError } from "../errors.ts";
import { ownSettings } from "../private-file.ts";
import type { Desk } from "./desk.ts";
import { onlyColors } from "./signs.ts";
import { plainOf } from "./theme.ts";

export const LINE_FILE = "config/line.json";
const MOST_FILE_BYTES = 16 << 10;
const SECONDS = 10;
const MOST_SECONDS = 3_600;
const PATIENCE_MS = 5_000;
/** One line is shown. Whoever writes more than this is not read to the end. */
const MOST_BYTES = 8 << 10;
const MOST_LETTERS = 400;
/** What the command gets from the shell of the person. A key that stands there is none of these. */
const KEPT = [
  ...["PATH", "HOME", "USER", "SHELL", "TMPDIR", "TZ"],
  ...["LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES"],
];

export interface OwnLine {
  readonly command: string;
  /** So long from the end of one to the beginning of the next. */
  readonly seconds: number;
}

/** Null: the person has none. */
export async function readLineCommand(appHome: string): Promise<OwnLine | null> {
  const found = await ownSettings(appHome, LINE_FILE, MOST_FILE_BYTES);
  if (found === null) return null;
  const { command, seconds = SECONDS, ...more } = found;
  const wrong = (why: string) => new UsageError(`${LINE_FILE} cannot be read: ${why}`);
  const [strange] = Object.keys(more);
  if (strange !== undefined) throw wrong(`"${oneLine(strange, 80)}" means nothing here`);
  if (typeof command !== "string" || command.trim() === "") throw wrong("command is a command");
  if (!Number.isInteger(seconds) || Number(seconds) < 1 || Number(seconds) > MOST_SECONDS)
    throw wrong(`seconds is a whole number from 1 to ${MOST_SECONDS}`);
  return { command: command.trim(), seconds: Number(seconds) };
}

/** The first line with something in it. Its colors go: the picture has its own ones, and none in some terminals. */
export function lineIn(output: string): string | null {
  const lines = plainOf(onlyColors(output)).split("\n");
  const first = lines.find((line) => line.trim() !== "");
  return first === undefined ? null : oneLine(first, MOST_LETTERS) || null;
}

/** What the command reads as JSON on its input. No word of the conversation is in it. */
export function lineFacts(desk: Desk): Record<string, unknown> {
  const { place, view, facts, sessionId, task } = desk;
  const { spent, context } = view;
  return {
    project: facts?.project?.ref.root ?? null,
    branch: place?.branch ?? null,
    mode: place?.mode ?? null,
    model: place?.model ?? null,
    is_local: place?.isLocal ?? null,
    session_id: sessionId,
    state: task === null ? "idle" : "works",
    tokens: spent.tokens,
    turns: spent.turns,
    cost_usd: spent.isCostKnown ? spent.cost : null,
    context_used: context?.used ?? null,
    context_window: context?.window ?? null,
  };
}

export interface LineCommandOptions extends OwnLine {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly facts: () => Record<string, unknown>;
  /** Null: there is nothing to show now. */
  readonly onLine: (line: string | null) => void;
  /** Why there is no line. The same reason is told once. */
  readonly onFault: (why: string) => void;
  readonly patienceMs?: number;
}

type Came = { readonly line: string | null } | { readonly why: string };

/** Asks the command again and again, one after the other, until it is stopped. */
export class LineCommand {
  readonly #options: LineCommandOptions;
  readonly #stop = new AbortController();
  #over: Promise<void> = Promise.resolve();
  #told: string | null = null;

  constructor(options: LineCommandOptions) {
    this.#options = options;
  }

  start(): void {
    this.#over = this.#goOn();
  }

  /** What is at work has ended with everything that it has begun. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#over;
  }

  async #goOn(): Promise<void> {
    const { signal } = this.#stop;
    while (!signal.aborted) {
      const came = await asked(this.#options, signal);
      if (signal.aborted) return;
      if ("why" in came) this.#tell(came.why);
      else this.#told = null;
      this.#options.onLine("why" in came ? null : came.line);
      await pause(this.#options.seconds * 1_000, signal);
    }
  }

  #tell(why: string): void {
    if (why === this.#told) return;
    this.#told = why;
    this.#options.onFault(`the command in ${LINE_FILE} gives no line: ${why}`);
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const timer = setTimeout(over, ms);
    function over(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", over);
      done();
    }
    signal.addEventListener("abort", over, { once: true });
    if (signal.aborted) over();
  });

function asked(options: LineCommandOptions, signal: AbortSignal): Promise<Came> {
  const { command, facts, patienceMs = PATIENCE_MS } = options;
  const env = Object.fromEntries(
    KEPT.flatMap((name) => (options.env[name] === undefined ? [] : [[name, options.env[name]]])),
  );
  return new Promise((done) => {
    // In the home of the person: a name without a folder is then never a program of the project. In a group of its own, without the terminal.
    const child = spawn("/bin/sh", ["-c", command], {
      ...{ cwd: options.env.HOME ?? homedir(), env, detached: true },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let [out, err, how] = ["", "", ""];
    let isEnough = false;
    const end = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // intentionally ignored: the whole group has ended already
      }
    };
    const timer = setTimeout(() => {
      how = `it had not ended after ${patienceMs / 1_000} s`;
      end();
    }, patienceMs);
    signal.addEventListener("abort", end, { once: true });
    const over = (came: Came) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done(came);
    };
    child.stdout.setEncoding("utf8").on("data", (piece: string) => {
      if (isEnough) return;
      out += piece;
      if (out.length < MOST_BYTES) return;
      isEnough = true;
      end();
    });
    child.stderr.setEncoding("utf8").on("data", (piece: string) => {
      err = (err + piece).slice(0, MOST_BYTES);
    });
    // intentionally ignored: a command that reads nothing of it ends with its own code, which is looked at below
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${JSON.stringify(facts())}\n`);
    child.once("error", ({ message }) => over({ why: `it did not begin (${message})` }));
    // What it has left behind would hold the output open, and one more would stay each time.
    child.once("exit", end);
    child.once("close", (code, by) => {
      if (how !== "") return over({ why: how });
      if (code === 0 || isEnough) return over({ line: lineIn(out) });
      const said = lineIn(err);
      over({ why: `${by ?? `exit ${code}`}${said === null ? "" : `, ${oneLine(said, 200)}`}` });
    });
    if (signal.aborted) end();
  });
}
