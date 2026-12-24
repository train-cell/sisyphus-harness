/**
 * A recorder that is a program of its own. It gets one line that says what it may send, and says one line for each event. It
 * is not believed before it has said that the person can see it, and it does not outlive the recording.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { type JsonValue, parseStrict } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import { eventOf, type RecordedEvent } from "./events.ts";
import type { Recorder, RecordingOrder } from "./recorder.ts";

export interface Program {
  readonly command: string;
  readonly args: readonly string[];
}

type Child = ChildProcess & { readonly stdin: Writable; readonly stdout: Readable };
export type Start = (program: Program) => Child;

/** It gets what it needs to run, and no secret that may be in the environment of the harness. */
export const startProgram: Start = ({ command, args }) =>
  spawn(command, [...args], {
    stdio: ["pipe", "pipe", "ignore"],
    env: Object.fromEntries(
      ["PATH", "HOME", "TMPDIR", "LANG"].flatMap((name) => {
        const value = process.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
  }) as Child;

export interface Patience {
  /** How long it may take until the person can see it. The first start of a program can be slow. */
  readonly readyMs: number;
  /** How long it may take to end by itself, and then after SIGTERM. */
  readonly leaveMs: number;
}

const PATIENCE: Patience = { readyMs: 60_000, leaveMs: 2_000 };

/** What a program says about itself. Everything else that it says is an event. */
const REFUSALS: { readonly [code: string]: string } = {
  ERR_RECORD_PERMISSION:
    "macOS does not let this program see other windows. Allow it in System Settings, Privacy & Security, Accessibility, and start again",
};

export class ProgramRecorder implements Recorder {
  readonly #program: Program;
  readonly #start: Start;
  readonly #patience: Patience;

  constructor(program: Program, start: Start = startProgram, patience: Patience = PATIENCE) {
    this.#program = program;
    this.#start = start;
    this.#patience = patience;
  }

  async *record(order: RecordingOrder, signal: AbortSignal): AsyncGenerator<RecordedEvent> {
    signal.throwIfAborted();
    const child = this.#start(this.#program);
    const lines = createInterface({ input: child.stdout });
    let lost: RuntimeError | null = null;
    const give = (error: RuntimeError | null) => {
      lost ??= error;
      lines.close();
    };
    const stop = () => give(null);
    const timer = setTimeout(
      () => give(invisible("did not say in time that it is visible")),
      this.#patience.readyMs,
    );
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => give(gone("could not be started")));
    child.stdin.on("error", () => undefined); // intentionally ignored: the end of the program says it
    // The rest of the order is only for the person. Its input stays open: when it closes, the program has to end.
    const { language, inputs } = order;
    child.stdin.write(`${JSON.stringify({ language: language ?? "en", inputs })}\n`);
    let isVisible = false;
    try {
      for await (const line of lines) {
        const said = valueIn(line);
        if (isAbout(said, "refused")) throw refused(said.code);
        if (isAbout(said, "hidden")) throw invisible("is not visible any more");
        if (!isVisible) {
          if (!isAbout(said, "ready")) throw invisible("sent something before it was visible");
          isVisible = true;
          clearTimeout(timer);
          continue;
        }
        const event = eventOf(said);
        if (event === null) {
          throw new RuntimeError(
            "ERR_RECORDER_FORM",
            "the recorder said something in another form",
          );
        }
        yield event;
        signal.throwIfAborted();
        if (event.type === "end") return;
      }
      signal.throwIfAborted();
      throw lost ?? gone("ended before the person had stopped it");
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      lines.close();
      await this.#ended(child);
    }
  }

  /** Closes its input, then asks it to end, then ends it. Nothing goes on recording after this. */
  async #ended(child: Child): Promise<void> {
    if (child.pid === undefined) return;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end();
    const { leaveMs } = this.#patience;
    const timers = [
      setTimeout(() => child.kill("SIGTERM"), leaveMs),
      setTimeout(() => child.kill("SIGKILL"), 2 * leaveMs),
    ];
    await exited;
    for (const timer of timers) clearTimeout(timer);
  }
}

type Members = { readonly [name: string]: JsonValue };

function valueIn(line: string): JsonValue {
  try {
    return parseStrict(line);
  } catch {
    // intentionally ignored: what is no JSON is no event, and the caller says so
    return null;
  }
}

const isAbout = (value: JsonValue, type: string): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value) && value.type === type;

function refused(code: JsonValue | undefined): RuntimeError {
  const known = typeof code === "string" && Object.hasOwn(REFUSALS, code) ? code : null;
  return known === null
    ? gone("does not want to start")
    : new RuntimeError(known, REFUSALS[known] ?? "");
}

const invisible = (what: string) =>
  new RuntimeError("ERR_RECORD_INVISIBLE", `the recorder ${what}`);
const gone = (what: string) => new RuntimeError("ERR_RECORDER_LOST", `the recorder ${what}`);
