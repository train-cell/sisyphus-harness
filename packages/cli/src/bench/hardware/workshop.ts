/**
 * The private folder of a measurement and every program that it starts. Both are gone when it closes, also after Ctrl-C or with
 * its window, and the next measurement removes what one left behind that was killed.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

/** The name has the process in it, so that a later measurement knows whether anybody still uses the folder. */
const NAME = /^hbench-(\d+)-/;
const MAX_OUTPUT = 64 * 1024;
/** What a shell says about a program that SIGHUP ended. */
const HUNG_UP = 129;

type Env = Readonly<Record<string, string | undefined>>;

export interface Ended {
  /** From the start of the program to its end. */
  readonly ms: number;
  readonly out: string;
  /** The last of what it said about itself: `dd` gives its numbers there. */
  readonly err: string;
}

export class Workshop {
  readonly folder: string;
  readonly #programs = new Set<ChildProcess>();
  readonly #atExit = () => this.#endNow();
  /** The window was closed. Without this the program would end at once and leave its folder. */
  readonly #hangUp = () => process.exit(HUNG_UP);

  private constructor(folder: string) {
    this.folder = folder;
    process.once("exit", this.#atExit);
    process.once("SIGHUP", this.#hangUp);
  }

  static open(env: Env): Workshop {
    // On Linux /tmp often lies in the memory, and then nothing here would measure the disk.
    const base = env.TMPDIR || (process.platform === "linux" ? "/var/tmp" : tmpdir());
    removeLeft(base);
    return new Workshop(mkdtempSync(join(base, `hbench-${process.pid}-`)));
  }

  /** Starts a program that ends with this workshop. It gets nothing of the environment but the places of programs. */
  start(
    program: string,
    words: readonly string[],
    env: Env = {},
    stdin: "pipe" | "ignore" = "ignore",
  ) {
    const child = spawn(program, [...words], {
      cwd: this.folder,
      stdio: [stdin, "pipe", "pipe"],
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C", TMPDIR: this.folder, ...env },
    });
    this.#programs.add(child);
    const forget = () => this.#programs.delete(child);
    child.once("exit", forget);
    child.once("error", forget);
    return child;
  }

  /** Runs a program to its end. After the signal it is killed, and only then this ends. */
  run(program: string, words: readonly string[], signal: AbortSignal): Promise<Ended> {
    signal.throwIfAborted();
    const began = performance.now();
    const child = this.start(program, words);
    const said = { out: "", err: "" };
    child.stdout?.on("data", (piece: Buffer) => {
      said.out = `${said.out}${piece}`.slice(-MAX_OUTPUT);
    });
    child.stderr?.on("data", (piece: Buffer) => {
      said.err = `${said.err}${piece}`.slice(-MAX_OUTPUT);
    });
    const kill = () => void child.kill("SIGKILL");
    signal.addEventListener("abort", kill, { once: true });
    let ms = 0;
    child.once("exit", () => {
      ms = performance.now() - began;
    });
    return new Promise<Ended>((done, fail) => {
      child.once("error", fail);
      child.once("close", (code) => {
        if (signal.aborted) fail(signal.reason);
        else if (code === 0) done({ ms, ...said });
        else fail(new ProgramFailed(code));
      });
    }).finally(() => signal.removeEventListener("abort", kill));
  }

  /** Ends what still runs and removes the folder. */
  async close(): Promise<void> {
    const ends = [...this.#programs].map(
      (child) =>
        new Promise<void>((done) => {
          child.once("exit", () => done());
          child.kill("SIGKILL");
        }),
    );
    await Promise.all(ends);
    await rm(this.folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    process.off("exit", this.#atExit);
    process.off("SIGHUP", this.#hangUp);
  }

  /** The program ends without waiting, for example at the second Ctrl-C. Nothing here may wait either. */
  #endNow(): void {
    for (const child of this.#programs) child.kill("SIGKILL");
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
}

export class ProgramFailed extends Error {
  readonly code = "ERR_BENCH_PROGRAM";

  constructor(exit: number | null) {
    super(exit === null ? "it was ended from outside" : `it ended with ${exit}`);
  }
}

/** Folders of measurements whose process is gone. Only those of this user, and only with this name. */
function removeLeft(base: string): void {
  for (const name of readdirSync(base)) {
    const pid = Number(NAME.exec(name)?.[1] ?? 0);
    if (pid === 0 || isAlive(pid)) continue;
    const folder = join(base, name);
    try {
      const found = lstatSync(folder);
      if (!found.isDirectory() || found.uid !== process.getuid?.()) continue;
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // intentionally ignored: another measurement removes it at this moment, and the next one looks again
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    // A process of somebody else lives too.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
