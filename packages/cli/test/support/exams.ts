/** One place for the tests of `bench model`: a real kernel whose exercises come from a known seed, and models that a test plays. */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContractTypes, ModelLevel } from "@harness/protocol";
import { type Kind, kernelsDraw, type Student, student, type Task, tasksOf } from "./student.ts";
import type { Around, Said } from "./terminal.ts";
import { Workshop } from "./workshop.ts";

type Receipt = ContractTypes["AbilityReceipt"];

/** Only a net under a measurement that hangs. Each one is up to 71 real runs in a real kernel, and on a busy computer that takes minutes. */
export const HANGS = 1_800_000;

export class Exams {
  /** Whoever answers at this moment. */
  model!: Student;
  readonly shop: Workshop;
  readonly #tasks: readonly Task[];
  /** The exercises of the seed. */
  readonly #place: string;
  /** Where the projects of the exercises lie. It has to be empty after each measurement. */
  readonly #temporary = mkdtempSync(join(tmpdir(), "t-"));
  readonly #open: Student[] = [];

  private constructor(shop: Workshop, tasks: readonly Task[], place: string) {
    this.shop = shop;
    this.#tasks = tasks;
    this.#place = place;
  }

  static async open(seed: string, options?: Parameters<typeof Workshop.open>[0]): Promise<Exams> {
    const place = mkdtempSync(join(tmpdir(), "t-"));
    kernelsDraw(place, seed);
    return new Exams(await Workshop.open(options), tasksOf(seed), place);
  }

  /** Each kind of model has its own name: the kernel takes the exercises of one seed only once from the same model. */
  async play(kind: Kind, id = "tiny:1b", more: object = {}): Promise<Student> {
    this.model = await student(this.#tasks, kind, id);
    this.#open.push(this.model);
    const models = [{ id, context_window: 128_000, ...more }];
    const base_url = `${this.model.url}/v1`;
    const provider = { id: "here", dialect: "openai", base_url, models };
    this.shop.models({ default: `here/${id}`, providers: [provider] });
    return this.model;
  }

  bench(words: readonly string[] = [], around: Around = {}): Promise<Said> {
    return this.shop.cli(["bench", "model", `here/${this.model.id}`, "--now", ...words], {
      ...around,
      cwd: this.#temporary,
      env: { ...this.shop.env, TMPDIR: this.#temporary, PATH: process.env.PATH },
    });
  }

  levelNow(version = this.model.digest, model_id = this.model.id): Promise<ModelLevel> {
    return this.shop.at.system.call("ability.level", {
      ...{ provider_id: "here", model_id, version, quantization: "Q4_K_M" },
    });
  }

  /** The models of one test end with it. The answer is what the exercises have left behind. */
  async endOfTest(): Promise<string[]> {
    for (const one of this.#open.splice(0)) await one.close();
    this.shop.limits({});
    return readdirSync(this.#temporary);
  }

  async close(): Promise<void> {
    for (const folder of [this.#place, this.#temporary])
      rmSync(folder, { recursive: true, force: true });
    await this.shop.close();
  }
}

export const jsonOf = (said: Said) =>
  said.json() as {
    receipt: Receipt;
    level: ModelLevel;
    profile: ContractTypes["ModelProfile"];
  };

export const ofFamilies = ({ results }: Receipt) =>
  Object.fromEntries(
    results.map(({ task_family, passed, attempts }) => [task_family, `${passed}/${attempts}`]),
  );

/** What a model shows that uses its tools well. */
export const TELLING = {
  ...{ tool_calls: "5/5", parallel_tools: "5/5", structured_output: "5/5", exact_edit: "5/5" },
  ...{ instructions_en: "5/5", instructions_el: "5/5", repair: "5/5" },
};
