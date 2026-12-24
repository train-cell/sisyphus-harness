/**
 * What the memory program knows about skills: the rules that each of them is held to, and which ones there are already
 * (docs/guides/SKILLS.md, decisions D24 and D26). It is asked for both, so that a skill that was shown is held to the same
 * rules as every other one.
 */
import { spawn } from "node:child_process";
import { RuntimeError } from "../errors.ts";

/** The Python of the harness. `cwd` is the folder in which its packages are. */
export interface PythonProgram {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

export interface Looked {
  /** What is wrong with the skill as a whole. */
  readonly faults: readonly string[];
  /** For each piece the kinds of private things in it, and never the things themselves. */
  readonly private: readonly (readonly string[])[];
}

export interface SkillRules {
  look(text: string, pieces: readonly string[]): Promise<Looked>;
}

/** Finds the skills that already answer to a request, by their ID. */
export interface SkillFinder {
  find(request: string): Promise<readonly string[]>;
}

/**
 * The rules have no operation in the memory program yet, so this calls their functions. A lesson without words of a teacher
 * has no solution that the text could give away. All other rules are the ones of a distilled skill.
 */
const ASK_THE_RULES = `
import json, sys, tempfile
from pathlib import Path
from harness_memory.curator.skill import FILE
from harness_memory.distill.clean import private_in
from harness_memory.distill.lesson import Lesson
from harness_memory.distill.rules import faults_of

asked = json.loads(sys.stdin.buffer.read())
nobody = Lesson("", "", (), (), "", "", "", (), "")
with tempfile.TemporaryDirectory() as place:
    folder = Path(place).resolve() / "skill"
    folder.mkdir()
    (folder / FILE).write_text(asked["text"], encoding="utf-8")
    faults = faults_of(folder, nobody, (), asked["words"])
private = [private_in(piece, asked["words"]) for piece in asked["pieces"]]
print(json.dumps({"faults": faults, "private": private}))
`;

export class MemoryRules implements SkillRules {
  readonly #python: PythonProgram;
  readonly #privateWords: readonly string[];

  /** `privateWords` are names that the person calls private. */
  constructor(python: PythonProgram, privateWords: readonly string[] = []) {
    this.#python = python;
    this.#privateWords = privateWords;
  }

  async look(text: string, pieces: readonly string[]): Promise<Looked> {
    const asked = { text, pieces, words: this.#privateWords };
    const answer = await ask(this.#python, ["-c", ASK_THE_RULES], asked);
    const { faults, private: found } = answer as { faults?: unknown; private?: unknown };
    const isWhole =
      isTexts(faults) &&
      Array.isArray(found) &&
      found.every(isTexts) &&
      found.length === pieces.length;
    if (!isWhole) throw failed("answered in another form");
    return { faults, private: found };
  }
}

export class MemoryFinder implements SkillFinder {
  readonly #python: PythonProgram;
  readonly #appHome: string;

  constructor(python: PythonProgram, appHome: string) {
    this.#python = python;
    this.#appHome = appHome;
  }

  async find(request: string): Promise<string[]> {
    const args = ["-m", "harness_memory", "--app-home", this.#appHome];
    const answer = await ask(this.#python, args, { id: "1", op: "choose_skill", request });
    const { ok, error } = answer as { ok?: { skill?: unknown; others?: unknown }; error?: unknown };
    const { code } = (error ?? {}) as { code?: unknown };
    if (typeof code === "string") throw failed(`could not look for a skill: ${code}`);
    const found = [ok?.skill, ...(isTexts(ok?.others) ? ok.others : [null])];
    if (!isTexts(found)) throw failed("answered in another form");
    return found.filter((skill) => skill !== "");
  }
}

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const PATIENCE_MS = 60_000;
const MOST_ANSWER = 1024 * 1024;

/** Starts the program for one question. What is asked goes through the pipe, so no list of processes shows it. */
function ask(python: PythonProgram, args: readonly string[], question: object): Promise<object> {
  const child = spawn(python.command, [...python.args, ...args], {
    cwd: python.cwd,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    const stop = (why: string) => {
      child.kill("SIGKILL");
      reject(failed(why));
    };
    const timer = setTimeout(() => stop("did not answer in time"), PATIENCE_MS);
    child.stdout.on("data", (part: Buffer) => {
      parts.push(part);
      size += part.length;
      if (size > MOST_ANSWER) stop("answered with too much");
    });
    child.stdin.on("error", () => undefined); // intentionally ignored: the end of the program says it
    child.once("error", () => stop("could not be started"));
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return stop("ended with an error");
      const answer = objectIn(Buffer.concat(parts).toString("utf8"));
      return answer === null ? stop("answered in another form") : resolve(answer);
    });
    child.stdin.end(`${JSON.stringify(question)}\n`);
  });
}

function objectIn(text: string): object | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" ? value : null;
  } catch {
    // intentionally ignored: the caller says that the answer has another form
    return null;
  }
}

const failed = (what: string) =>
  new RuntimeError("ERR_MEMORY_PROGRAM", `the memory program ${what}`);
