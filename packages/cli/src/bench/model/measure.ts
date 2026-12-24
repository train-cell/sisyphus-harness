/**
 * The measurement of one model, from its first exercise to its receipt (plan Appendix J2). A measurement that breaks off has no receipt.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractTypes, ModelLevel } from "@harness/protocol";
import {
  type AbilityResult,
  type EditFormat,
  type FormatTrial,
  isStillOpen,
  type ModelFacts,
  mayGoLarge,
  mostReserved,
  otherFormats,
  resultOf,
  type Step,
} from "@harness/router";
import type { ProviderAdapter } from "@harness/runtime";
import { count } from "../../show/look.ts";
import { VERSION } from "../../version.ts";
import { type Attempted, attempt, type Bench, BrokenOff, type Limits } from "./attempt.ts";
import type { Examiner, Exercise } from "./examiner.ts";
import { Meeting } from "./meeting.ts";
import { Meter, type Speed } from "./meter.ts";
import { familyText } from "./words.ts";

export type Receipt = ContractTypes["AbilityReceipt"];
type Rules = NonNullable<ModelLevel["rules"]>;
type Usage = Receipt["usage"];

export interface Measurement extends Bench {
  readonly examiner: Examiner;
  readonly seed: string;
  readonly steps: readonly Step[];
  readonly rules: Rules;
  /** The edit format that the model works with now. */
  readonly editFormat: EditFormat;
  /** How many requests at the same time are tried. */
  readonly atOnce: readonly number[];
  /** Dollars for all of it, or null when nobody has said a limit. */
  readonly mostDollars: number | null;
  readonly say: (text: string) => void;
  /** Asks the server once more who the model is. */
  readonly factsNow: () => Promise<ModelFacts>;
}

export interface Measured {
  readonly receipt: Receipt;
  readonly trials: readonly FormatTrial[];
}

/** Text of a length that any model can write, so that its speed can be seen. */
const SPEED: Exercise = {
  prompt:
    "Write the numbers from one to sixty in words, one in each line, and nothing else. Use no tool.",
  files: { "README.md": "This project is empty.\n" },
  language: "en",
};
const SPEED_LIMITS = { time_limit_s: 180, token_limit: 40_000 };

export async function measureModel(given: Measurement): Promise<Measured> {
  const purse = new Purse(given);
  const meter = new Meter();
  const at_once = await speedAtOnce(given, purse, meter);
  const attempts: Receipt["attempts"] = [];
  const results: AbilityResult[] = [];
  for (const step of given.steps) {
    if (step.decides === 2 && !mayGoLarge(results, given.rules)) {
      given.say(
        `· ${familyText(step.family.name)}: not asked, because the small ones did not pass`,
      );
      continue;
    }
    const passed: boolean[] = [];
    while (isStillOpen(step, passed, given.rules)) {
      const exercise = passed.length;
      const done = await one(given, step, exercise, purse, { around: meter.around });
      attempts.push({
        run_id: done.runId,
        task_family: step.family.name,
        exercise,
        ...done.verdict,
      });
      passed.push(done.verdict.passed);
    }
    const result = resultOf(step.family.name, passed);
    results.push(result);
    given.say(`· ${familyText(step.family.name)}: ${result.passed} of ${result.attempts} right`);
  }
  const trials = await formatTrials(given, results, purse);
  const { facts, provider, info } = given.model;
  const { suite } = given.examiner;
  const receipt: Receipt = {
    format: "ability_receipt/1",
    model: {
      provider_id: provider.id,
      model_id: info.id,
      version: facts.version,
      revision: facts.revision,
      quantization: facts.quantization,
    },
    suite: { version: suite.version, sha256: suite.sha256, seed: given.seed },
    measured_utc: new Date().toISOString(),
    harness_version: VERSION,
    speed: { ...meter.speed(), at_once },
    results,
    attempts,
    usage: purse.usage,
  };
  return { receipt, trials };
}

/** One exercise with its verdict. */
async function one(
  given: Measurement,
  { family }: Step,
  index: number,
  purse: Purse,
  options: Parameters<typeof attempt>[3],
) {
  const exercise = await given.examiner.exercise(family.name, index);
  const done = await attempt(given, exercise, purse.limitsFor(family), options);
  purse.pay(done);
  await isTheSame(given);
  const verdict = await given.examiner.grade(family.name, index, done.work);
  return { runId: done.runId, verdict };
}

/** A server that has much to do says nothing for a moment, and that is no other model. So it is asked again. */
const ASKED_AGAIN = 3;

/** After each answer of the model: a result belongs to one version, and another one can come and go while the measurement works. */
async function isTheSame({ model, factsNow, signal }: Measurement): Promise<void> {
  const { facts: before } = model;
  let now = await factsNow();
  for (let tries = 0; tries < ASKED_AGAIN; tries += 1) {
    if (before.revision === null || now.revision !== null) break;
    await sleep(1_000, undefined, { signal });
    now = await factsNow();
  }
  if (now.version !== before.version || now.quantization !== before.quantization)
    throw new BrokenOff("the server gives another version of the model now than at the beginning");
}

/** The other ways to write an edit, when the one in use was not always right. They propose a profile and give no right. */
async function formatTrials(
  given: Measurement,
  results: readonly AbilityResult[],
  purse: Purse,
): Promise<FormatTrial[]> {
  const step = given.steps.find(({ family }) => family.name === "exact_edit");
  const plain = results.find(({ task_family }) => task_family === "exact_edit");
  if (step === undefined) return [];
  const trials: FormatTrial[] = [];
  for (const format of otherFormats(given.editFormat, plain)) {
    let passed = 0;
    let attempts = 0;
    // The exercises of before, so that both formats had the same ones. One that is wrong is reason enough to stop.
    while (attempts < step.attempts && passed === attempts) {
      const { verdict } = await one(given, step, attempts, purse, { editFormat: format });
      attempts += 1;
      passed += verdict.passed ? 1 : 0;
    }
    trials.push({ format, attempts, passed });
    given.say(`· exact edits with the format ${format}: ${passed} of ${attempts} right`);
  }
  return trials;
}

const UNKNOWN: Speed = { ttft_ms: null, tokens_per_second: null };

/** One request alone counts for the speed of the model as well: the answers of the exercises are often too short for it. */
async function speedAtOnce(
  given: Measurement,
  purse: Purse,
  alone: Meter,
): Promise<Receipt["speed"]["at_once"]> {
  const looks: Receipt["speed"]["at_once"] = [];
  for (const requests of given.atOnce) {
    const meter = requests === 1 ? alone : new Meter();
    const limits = purse.limitsFor(SPEED_LIMITS, requests);
    const meeting = new Meeting(requests);
    // The meter begins to count when the request really goes out.
    const around = (provider: ProviderAdapter) => meeting.around(meter.around(provider));
    const runs = Array.from({ length: requests }, () => attempt(given, SPEED, limits, { around }));
    // Every run has its end before the first failure is told: none of them works on without anybody.
    const ends = await Promise.allSettled(runs);
    for (const end of ends) if (end.status === "fulfilled") purse.pay(end.value);
    const failed = ends.find((end) => end.status === "rejected");
    if (failed !== undefined) throw failed.reason;
    await isTheSame(given);
    const speed: Speed = meeting.isComplete ? meter.speed() : UNKNOWN;
    looks.push({ requests, ...speed });
    const rate = speed.tokens_per_second;
    const unknownWhy = meeting.isComplete
      ? "unknown, because the server does not send the answer piece by piece with its tokens"
      : "unknown, because the requests did not come together";
    const told = rate === null ? unknownWhy : `${rate} tokens a second`;
    given.say(`· speed with ${count(requests, "request")} at once: ${told}`);
  }
  return looks;
}

const COUNTED = [
  "input_uncached_tokens",
  "input_cached_tokens",
  "output_tokens",
  "cost_usd",
] as const;
type Used = Record<(typeof COUNTED)[number], number | null>;

/** What is used, and what may still be used. */
class Purse {
  readonly #price: Measurement["model"]["info"]["price"];
  readonly #most: number | null;
  readonly #used: Used = {
    input_uncached_tokens: 0,
    input_cached_tokens: 0,
    output_tokens: 0,
    cost_usd: 0,
  };

  constructor({ model, mostDollars }: Measurement) {
    this.#price = model.info.price;
    this.#most = mostDollars;
  }

  /** The limits of one of `together` runs that begin now. */
  limitsFor({ time_limit_s, token_limit }: Omit<Limits, "cost">, together = 1): Limits {
    const cost = this.#price === null ? null : mostReserved(token_limit, this.#price);
    if (cost === null || this.#most === null) return { time_limit_s, token_limit, cost };
    if (this.#used.cost_usd === null)
      throw new BrokenOff(
        "the server does not say enough about what it used, so nobody knows how much is left of the money that you have allowed. Without --max-cost each exercise still has its own limit",
      );
    const left = this.#most - this.#used.cost_usd;
    if (left <= 0) throw new BrokenOff("the money that you have allowed is used up");
    return { time_limit_s, token_limit, cost: Math.min(cost, left / together) };
  }

  /** A number that one run does not know is not known for all of them either. */
  pay({ usage }: Attempted): void {
    for (const name of COUNTED) {
      const [before, more] = [this.#used[name], usage[name]];
      this.#used[name] = before === null || more === null ? null : before + more;
    }
  }

  get usage(): Usage {
    return this.#used;
  }
}

/** The most that all of it can use, if every exercise is asked and every one goes to its limit. */
export function mostOf(
  steps: readonly Step[],
  atOnce: readonly number[],
): { readonly tokens: number; readonly seconds: number; readonly exercises: number } {
  const [edit] = steps.filter(({ family }) => family.name === "exact_edit");
  const all = [...steps, ...(edit === undefined ? [] : [{ ...edit, attempts: 2 * edit.attempts }])];
  const sum = (value: (step: Step) => number) =>
    all.reduce((total, step) => total + step.attempts * value(step), 0);
  const speedRuns = atOnce.reduce((total, requests) => total + requests, 0);
  return {
    tokens: sum(({ family }) => family.token_limit) + speedRuns * SPEED_LIMITS.token_limit,
    seconds: sum(({ family }) => family.time_limit_s) + atOnce.length * SPEED_LIMITS.time_limit_s,
    exercises: steps.reduce((total, { attempts }) => total + attempts, 0),
  };
}
