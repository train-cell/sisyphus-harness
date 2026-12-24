/**
 * The examiner of a measurement, a program of its own (plan Appendix J2, "Proof"). It makes the exercises from a seed and judges what
 * came back with programs, never with a model. The seed goes to it over its input: arguments can be read by every process of the user.
 */
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { ContractTypes } from "@harness/protocol";
import type { AbilityFamily, ExamFamily } from "@harness/router";
import { NotAvailable } from "../../errors.ts";
import type { Workshop } from "../hardware/workshop.ts";

const PYTHON = resolve(fileURLToPath(import.meta.url), "../../../../../../.venv/bin/python");

export interface Suite {
  readonly version: string;
  readonly sha256: string;
  readonly families: readonly ExamFamily[];
}

export interface Exercise {
  readonly prompt: string;
  /** The project at the beginning: the text of each file by its path. */
  readonly files: Readonly<Record<string, string>>;
  readonly language: "en" | "el";
}

/** What came back from the model. */
export interface Work {
  readonly folder: string;
  readonly finalText: string;
  /** `completed`, or why the run ended before. */
  readonly ended: string;
  /** The most calls that it made in one answer. */
  readonly callsTogether: number;
}

export type Verdict = Pick<ContractTypes["AbilityAttempt"], "passed" | "why">;

type Said = { readonly ok: unknown } | { readonly error: string; readonly detail: string };

/** The examiner itself failed. That says nothing about the model, so there is no result. */
export class ExamBroke extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const MOST_WHY = 500;

export class Examiner {
  readonly suite: Suite;
  readonly #talk: Talk;

  private constructor(talk: Talk, suite: Suite) {
    this.#talk = talk;
    this.suite = suite;
  }

  /** It ends with the workshop. */
  static async open(workshop: Workshop, seed: string): Promise<Examiner> {
    if (!existsSync(PYTHON))
      throw new NotAvailable(
        "Python is not set up for the exercises. In a checkout: scripts/setup.sh",
      );
    // Some exercises are in TypeScript. The Node that judges them is the one that this program runs in.
    const env = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
    const talk = new Talk(workshop.start(PYTHON, ["-m", "harness_eval.ability"], env, "pipe"));
    return new Examiner(talk, (await talk.ask({ do: "open", seed })) as Suite);
  }

  async exercise(family: AbilityFamily, index: number): Promise<Exercise> {
    return (await this.#talk.ask({ do: "exercise", family, index })) as Exercise;
  }

  async grade(family: AbilityFamily, index: number, work: Work): Promise<Verdict> {
    const said = (await this.#talk.ask({
      do: "grade",
      family,
      index,
      work: work.folder,
      final_text: work.finalText,
      ended: work.ended,
      calls_together: work.callsTogether,
    })) as { passed: boolean; why: string };
    const why = [...said.why].slice(0, MOST_WHY).join("");
    return { passed: said.passed, why: said.passed ? null : why || "it was not right" };
  }
}

/** One question after the other, each one line of JSON, and so is each answer. */
class Talk {
  readonly #child: ChildProcess;
  readonly #lines: AsyncIterator<string>;
  #last: Promise<unknown> = Promise.resolve();
  #err = "";

  constructor(child: ChildProcess) {
    if (child.stdout === null) throw new TypeError("the examiner has an output");
    this.#child = child;
    this.#lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stderr?.on("data", (piece: Buffer) => {
      this.#err = `${this.#err}${piece}`.slice(-2_000);
    });
    child.once("error", () => undefined); // intentionally ignored: its output ends then, and `#next` says that
    child.stdin?.on("error", () => undefined); // intentionally ignored: the same
  }

  ask(question: object): Promise<unknown> {
    const mine = this.#last.then(() => this.#next(question));
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  async #next(question: object): Promise<unknown> {
    this.#child.stdin?.write(`${JSON.stringify(question)}\n`);
    const { value, done } = await this.#lines.next();
    if (done === true) {
      const last = this.#err.trim().split("\n").at(-1) ?? "";
      throw new ExamBroke("ERR_EXAM_ENDED", `the examiner ended before its answer. ${last}`.trim());
    }
    const said = JSON.parse(value) as Said;
    if ("error" in said)
      throw new ExamBroke(said.error, `the examiner could not judge: ${said.detail}`);
    return said.ok;
  }
}
