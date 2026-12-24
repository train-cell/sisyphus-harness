/** The memory program of the harness, asked over its pipe with one line for each question (docs/guides/MEMORY.md). */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseStrict } from "../../../packages/protocol/src/index.ts";
import { ExperimentError } from "./errors.ts";
import { HERE } from "./settings.ts";

const ROOT = resolve(HERE, "../..");
const PYTHON = resolve(ROOT, ".venv/bin/python");
const PATIENCE_MS = 120_000;

/** Of the answer to `search`, what an arm needs. */
export interface Found {
  readonly mode: string;
  readonly hits: readonly {
    readonly note_id: string;
    readonly title: string;
    readonly passage: string;
  }[];
}

/** A note that waits for its owner. */
export interface Waiting {
  readonly note: {
    readonly note_id: string;
    readonly origin_id: string;
    readonly content_sha256: string;
  };
}

export class MemoryProgram {
  readonly #child: ChildProcess;
  readonly #waiting = new Map<string, (line: string | null) => void>();
  #asked = 0;

  /** `asOwner`: a person sits in front of it and decides which notes count. A model is never given such a program. */
  constructor(home: string, env: NodeJS.ProcessEnv, embedder: readonly string[], asOwner = false) {
    const words = ["-m", "harness_memory", "--app-home", home, ...embedder];
    this.#child = spawn(PYTHON, asOwner ? [...words, "--as-owner"] : words, {
      ...{ cwd: ROOT, env, stdio: ["pipe", "pipe", "inherit"] as const },
    });
    const { stdout, stdin } = this.#child;
    if (stdout === null || stdin === null) throw failed("it has no pipes");
    createInterface({ input: stdout }).on("line", (line) => {
      const { id } = JSON.parse(line) as { id: string };
      this.#waiting.get(id)?.(line);
    });
    // intentionally ignored: the end of the program is the answer to every open question
    stdin.on("error", () => undefined);
    const ended = () => {
      for (const settle of this.#waiting.values()) settle(null);
    };
    this.#child.once("error", ended);
    this.#child.once("close", ended);
  }

  async ask<T>(op: string, members: object = {}): Promise<T> {
    const id = String(++this.#asked);
    let timer: NodeJS.Timeout | undefined;
    const line = await new Promise<string | null>((settle) => {
      this.#waiting.set(id, settle);
      timer = setTimeout(() => settle(null), PATIENCE_MS);
      if (this.#child.exitCode !== null || this.#child.signalCode !== null) settle(null);
      else this.#child.stdin?.write(`${JSON.stringify({ id, op, ...members })}\n`);
    });
    clearTimeout(timer);
    this.#waiting.delete(id);
    if (line === null) throw failed(`it did not answer ${op}`);
    const { ok, error } = parseStrict(line) as unknown as {
      ok?: T;
      error?: { code: string; message: string };
    };
    if (ok === undefined) throw failed(`${op}: ${error?.code}: ${error?.message}`);
    return ok;
  }

  /** What it holds in the memory of the computer now, in MB. */
  megabytes(): number {
    const kilobytes = execFileSync("ps", ["-o", "rss=", "-p", String(this.#child.pid)], {
      encoding: "utf8",
    });
    return Math.round(Number(kilobytes) / 102.4) / 10;
  }

  /** It ends when its input closes. */
  async close(): Promise<void> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    const ended = new Promise((done) => this.#child.once("close", done));
    this.#child.stdin?.end();
    await ended;
  }
}

const failed = (why: string) => new ExperimentError("ERR_MEMORY", `the memory program: ${why}`);
