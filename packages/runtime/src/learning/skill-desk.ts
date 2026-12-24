/** Asks the memory program (`python -m harness_memory`) which skill a request calls for, and for the skill itself. */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { RuntimeError } from "../errors.ts";

export interface OpenedSkill {
  readonly source: "built-in" | "installed" | "project";
  readonly folder: string;
  /** The other files of the skill. */
  readonly files: readonly string[];
}

/** By the ID of a skill: the digest of the version that a session has in place of the live one, or an empty text for none of the store. */
export type SkillVersions = Readonly<Record<string, string>>;

export interface SkillDesk {
  /** The ID of the skill, or null when none fits. */
  choose(request: string, projectRoot: string, versions?: SkillVersions): Promise<string | null>;
  open(skill: string, projectRoot: string, versions?: SkillVersions): Promise<OpenedSkill>;
}

export interface MemoryCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}

interface Waiting {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

const PATIENCE_MS = 60_000;

/** Starts the program when it is needed. It ends by itself after a while, and then the next question starts it again. */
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
  ): Promise<string | null> {
    const asked = { request, project_root: projectRoot, versions };
    const answer = (await this.#ask("choose_skill", asked)) as { skill?: unknown };
    if (typeof answer?.skill !== "string") throw strange("choose_skill");
    return answer.skill === "" ? null : answer.skill;
  }

  async open(
    skill: string,
    projectRoot: string,
    versions: SkillVersions = {},
  ): Promise<OpenedSkill> {
    const answer = await this.#ask("open_skill", { skill, project_root: projectRoot, versions });
    const { source, folder, files } = (answer ?? {}) as Partial<OpenedSkill>;
    const isKnown = source === "built-in" || source === "installed" || source === "project";
    if (!isKnown || typeof folder !== "string" || !Array.isArray(files))
      throw strange("open_skill");
    return { source, folder, files };
  }

  /** Ends the program that this one started, if it runs. */
  async close(): Promise<void> {
    const child = this.#child;
    if (child === null) return;
    const ended = new Promise((done) => child.once("close", done));
    child.stdin?.end();
    await ended;
  }

  #ask(op: string, members: object): Promise<unknown> {
    const child = this.#running();
    const id = String(++this.#asked);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new RuntimeError("ERR_TIMEOUT", `the memory program did not answer ${op}`));
      }, PATIENCE_MS);
      const settle =
        <T>(act: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          this.#waiting.delete(id);
          act(value);
        };
      this.#waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      child.stdin?.write(`${JSON.stringify({ id, op, ...members })}\n`);
    });
  }

  #running(): ChildProcess {
    if (this.#child !== null) return this.#child;
    const { command, args, cwd } = this.#start;
    const child = spawn(command, [...args], {
      stdio: ["pipe", "pipe", "ignore"],
      ...(cwd === undefined ? {} : { cwd }),
    });
    this.#child = child;
    const lost = (why: string) => {
      if (this.#child === child) this.#child = null;
      const error = new RuntimeError("ERR_MEMORY_PROGRAM", `the memory program ${why}`);
      for (const { reject } of [...this.#waiting.values()]) reject(error);
    };
    child.once("error", () => lost("could not be started"));
    child.once("close", () => lost("ended"));
    child.stdin?.on("error", () => lost("does not listen"));
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
      this.#take(line);
    });
    return child;
  }

  #take(line: string): void {
    let answer: { id?: unknown; ok?: unknown; error?: { code?: unknown; message?: unknown } };
    try {
      answer = JSON.parse(line) as typeof answer;
    } catch {
      // Nobody can say which question a broken line belongs to.
      for (const { reject } of [...this.#waiting.values()]) reject(strange("a question"));
      return;
    }
    const waiting = this.#waiting.get(String(answer.id));
    if (answer.error === undefined) {
      waiting?.resolve(answer.ok);
      return;
    }
    const { code, message } = answer.error;
    const known = typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_MEMORY_PROGRAM";
    waiting?.reject(new RuntimeError(known, String(message)));
  }
}

const strange = (op: string) =>
  new RuntimeError("ERR_MEMORY_PROGRAM", `the memory program answered ${op} in another form`);
