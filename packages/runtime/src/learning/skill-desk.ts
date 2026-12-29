/**
 * The memory program (`python -m harness_memory`) as one client for everything that asks it: the skill desk, and the page's search and
 * notes. One program is started by the first question, answers the next ones, and is ended by `close`. A program that stops answering,
 * that answers in another form, that answers with too much, or that ends, is ended, and the questions that wait for it are refused with
 * the reason; the next question starts a new one.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { RuntimeError } from "../errors.ts";

export interface OpenedSkill {
  readonly source: "built-in" | "installed" | "project";
  readonly folder: string;
  /** The other files of the skill. */
  readonly files: readonly string[];
}

/** By the ID of a skill: the digest of the version that a session has in place of the live one, or an empty text for none of the store. */
export type SkillVersions = Readonly<Record<string, string>>;

/** `parts` is the folder of a trial. Its versions are in no store, so they are read from there. */
export interface SkillDesk {
  /** The ID of the skill, or null when none fits. */
  choose(
    request: string,
    projectRoot: string,
    versions?: SkillVersions,
    parts?: string,
  ): Promise<string | null>;
  open(
    skill: string,
    projectRoot: string,
    versions?: SkillVersions,
    parts?: string,
  ): Promise<OpenedSkill>;
}

export interface MemoryCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  /** How long a question waits for its answer. Sixty seconds unless the caller says otherwise. */
  readonly patienceMs?: number;
  /** How long the program may take to end after its input is closed, before it is killed. Five seconds unless the caller says otherwise. */
  readonly stopMs?: number;
}

interface Waiting {
  /** The program that was asked; a question is refused only by the program it went to. */
  readonly child: ChildProcess;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

const PATIENCE_MS = 60_000;
const STOP_MS = 5_000;
/** The most that one answer may hold, in bytes. */
const MOST_ANSWER = 8 << 20;
const NEW_LINE = 10;

/** One client of the memory program: a program that stays for the questions of one owner, and is ended with `close`. */
export class MemoryProgram implements SkillDesk {
  readonly #start: MemoryCommand;
  readonly #waiting = new Map<string, Waiting>();
  #child: ChildProcess | null = null;
  #asked = 0;

  constructor(start: MemoryCommand) {
    this.#start = start;
  }

  async choose(
    request: string,
    projectRoot: string,
    versions: SkillVersions = {},
    parts = "",
  ): Promise<string | null> {
    const asked = { request, project_root: projectRoot, versions, parts };
    const answer = (await this.ask("choose_skill", asked)) as { skill?: unknown };
    if (typeof answer?.skill !== "string") throw strange("choose_skill");
    return answer.skill === "" ? null : answer.skill;
  }

  async open(
    skill: string,
    projectRoot: string,
    versions: SkillVersions = {},
    parts = "",
  ): Promise<OpenedSkill> {
    const asked = { skill, project_root: projectRoot, versions, parts };
    const answer = await this.ask("open_skill", asked);
    const { source, folder, files } = (answer ?? {}) as Partial<OpenedSkill>;
    const isKnown = source === "built-in" || source === "installed" || source === "project";
    if (!isKnown || typeof folder !== "string" || !Array.isArray(files))
      throw strange("open_skill");
    return { source, folder, files };
  }

  /**
   * One question to the program: the value of its answer. A refusal is a `RuntimeError` with the code that the program gave, and
   * `ERR_MEMORY_PROGRAM` when it gave none. The program is started by the first question, and the others go to the same one.
   */
  ask(op: string, members: object = {}): Promise<unknown> {
    const child = this.#running();
    const id = String(++this.#asked);
    const patience = this.#start.patienceMs ?? PATIENCE_MS;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new RuntimeError("ERR_TIMEOUT", `the memory program did not answer ${op}`));
        // A program that does not answer in time is ended, and the next question starts a new one.
        if (this.#child === child) this.#child = null;
        child.kill("SIGKILL");
      }, patience);
      const settle =
        <T>(act: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          this.#waiting.delete(id);
          act(value);
        };
      this.#waiting.set(id, { child, resolve: settle(resolve), reject: settle(reject) });
      child.stdin?.write(`${JSON.stringify({ id, op, ...members })}\n`);
    });
  }

  /** Ends the program that this one started, if it runs. A program that does not end in time is killed. */
  async close(): Promise<void> {
    const child = this.#child;
    if (child === null) return;
    const ended = new Promise<void>((done) => child.once("close", () => done()));
    const timer = setTimeout(() => child.kill("SIGKILL"), this.#start.stopMs ?? STOP_MS);
    child.stdin?.end();
    await ended;
    clearTimeout(timer);
  }

  #running(): ChildProcess {
    // A program that has ended is not asked again, even before its end has been noticed: the question starts a new one.
    const running = this.#child;
    if (running !== null && running.exitCode === null && running.signalCode === null)
      return running;
    const { command, args, cwd } = this.#start;
    const child = spawn(command, [...args], {
      stdio: ["pipe", "pipe", "ignore"],
      ...(cwd === undefined ? {} : { cwd }),
    });
    this.#child = child;
    const lost = (why: string) =>
      this.#refuse(child, new RuntimeError("ERR_MEMORY_PROGRAM", `the memory program ${why}`));
    child.once("error", () => lost("could not be started"));
    // Of a program that has just ended a busy computer hears first that nobody reads the question, and then of the end. So the end is waited
    // for. One that goes on without listening gets no other question and is ended: a signal does nothing to one that has ended by itself.
    let isDeaf = false;
    child.once("close", (_code, signal) =>
      lost(isDeaf && signal === "SIGKILL" ? "does not listen" : "ended"),
    );
    child.stdin?.on("error", () => {
      isDeaf = true;
      if (this.#child === child) this.#child = null;
      child.kill("SIGKILL");
    });
    // Counted as it comes: a line without an end would otherwise fill the memory of whoever waits for it.
    let pieces: Buffer[] = [];
    let size = 0;
    child.stdout?.on("data", (bytes: Buffer) => {
      let rest = bytes;
      for (let end = rest.indexOf(NEW_LINE); end !== -1; end = rest.indexOf(NEW_LINE)) {
        const line = Buffer.concat([...pieces, rest.subarray(0, end)]);
        pieces = [];
        size = 0;
        rest = rest.subarray(end + 1);
        if (!this.#take(child, line)) return;
      }
      pieces.push(rest);
      size += rest.length;
      if (size > MOST_ANSWER) this.#tooMuch(child);
    });
    return child;
  }

  /** The program is ended, and the questions that went to it are refused with the error. */
  #fail(child: ChildProcess, error: RuntimeError): void {
    // What it still says is read and thrown away.
    child.stdout?.removeAllListeners("data");
    child.stdout?.resume();
    child.kill("SIGKILL");
    this.#refuse(child, error);
  }

  /**
   * Forgets the program and refuses the questions that went to it, and only those: a question that went to a newer program
   * is not refused by the end of an older one.
   */
  #refuse(child: ChildProcess, error: RuntimeError): void {
    if (this.#child === child) this.#child = null;
    for (const waiting of [...this.#waiting.values()]) {
      if (waiting.child === child) waiting.reject(error);
    }
  }

  #tooMuch(child: ChildProcess): void {
    const words = "the memory program answered with too much";
    this.#fail(child, new RuntimeError("ERR_MEMORY_PROGRAM", words));
  }

  /** One line of the program. False when it cannot be trusted with the next one, and then it is ended. */
  #take(child: ChildProcess, line: Buffer): boolean {
    if (line.length > MOST_ANSWER) {
      this.#tooMuch(child);
      return false;
    }
    let answer: unknown;
    try {
      answer = JSON.parse(line.toString("utf8"));
    } catch {
      // intentionally ignored: it is no answer, and the next lines say so
    }
    if (typeof answer !== "object" || answer === null) {
      // Nobody can say which question a broken line belongs to.
      this.#fail(child, strange("a question"));
      return false;
    }
    const { id, ok, error } = answer as {
      id?: unknown;
      ok?: unknown;
      error?: { code?: unknown; message?: unknown };
    };
    const waiting = this.#waiting.get(String(id));
    if (error === undefined) {
      waiting?.resolve(ok);
      return true;
    }
    const known =
      typeof error.code === "string" && error.code.startsWith("ERR_")
        ? error.code
        : "ERR_MEMORY_PROGRAM";
    waiting?.reject(new RuntimeError(known, String(error.message)));
    return true;
  }
}

const strange = (op: string) =>
  new RuntimeError("ERR_MEMORY_PROGRAM", `the memory program answered ${op} in another form`);
