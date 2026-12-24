/**
 * The measurement of one model, from its first exercise to its receipt (plan Appendix J2). A measurement that breaks off has no receipt.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractTypes, ExamFamily, Exercise, ExerciseAgain } from "@harness/protocol";
import {
  type EditFormat,
  type FormatTrial,
  type ModelFacts,
  mostReserved,
  otherFormats,
} from "@harness/router";
import type { ProviderAdapter } from "@harness/runtime";
import { count } from "../../show/look.ts";
import {
  type Attempted,
  attempt,
  type Bench,
  BrokenOff,
  LimitReached,
  type Limits,
  NO_MONEY,
  type Task,
} from "./attempt.ts";
import type { Exam } from "./exam.ts";
import { Meeting } from "./meeting.ts";
import { Meter, type Speed } from "./meter.ts";
import { familyText } from "./words.ts";

export type Receipt = ContractTypes["AbilityReceipt"];
export interface Measurement extends Bench {
  readonly exam: Exam;
  /** The kinds of exercises that the kernel can ask, in its order. */
  readonly families: readonly ExamFamily[];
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
const SPEED: Task = {
  prompt:
    "Write the numbers from one to sixty in words, one in each line, and nothing else. Use no tool.",
  files: [{ path: "README.md", text: "This project is empty.\n" }],
};
const SPEED_LIMITS = { time_limit_s: 180, token_limit: 40_000 };

export async function measureModel(given: Measurement): Promise<Measured> {
  const purse = new Purse(given);
  const meter = new Meter();
  const at_once = await speedAtOnce(given, purse, meter);
  const tally = await counted(given, purse, meter);
  const trials = await formatTrials(given, tally.get("exact_edit"), purse);
  const { receipt } = await given.exam.end({ ...meter.speed(), at_once });
  return { receipt, trials };
}

type Tally = Pick<FormatTrial, "attempts" | "passed">;

/** Every exercise that counts. The kernel says which one comes, and when there are enough. */
async function counted(
  given: Measurement,
  purse: Purse,
  meter: Meter,
): Promise<ReadonlyMap<string, Tally>> {
  const tally = new Map<string, Tally>();
  for (;;) {
    const done = await one(given, purse, { around: meter.around });
    const now = done?.exercise.task_family;
    const [last, result] = [...tally].at(-1) ?? [];
    if (last !== undefined && last !== now && result !== undefined)
      given.say(`· ${familyText(last)}: ${result.passed} of ${result.attempts} right`);
    if (done === null || now === undefined) break;
    const { attempts, passed } = tally.get(now) ?? { attempts: 0, passed: 0 };
    tally.set(now, { attempts: attempts + 1, passed: passed + (done.isRight ? 1 : 0) });
  }
  for (const { name } of given.families)
    if (!tally.has(name))
      given.say(`· ${familyText(name)}: not asked, because the small ones did not pass`);
  return tally;
}

/** One exercise with its verdict, or null when none is left. */
async function one(
  given: Measurement,
  purse: Purse,
  options: Parameters<typeof attempt>[3],
  again?: ExerciseAgain,
): Promise<{ readonly exercise: Exercise; readonly isRight: boolean } | null> {
  const exercise = await given.exam.next(again);
  if (exercise === null) return null;
  const done = await attempt(given, exercise, purse.limitsFor(exercise), options);
  purse.pay(done);
  await isTheSame(given);
  try {
    const { passed: isRight } = await given.exam.judge(done.runId);
    return { exercise, isRight };
  } catch (error) {
    // The kernel does not count this run. The person hears of the limit that ended it.
    throw done.stoppedBy === null ? error : new LimitReached(done.stoppedBy, { cause: error });
  }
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

/**
 * Why a trial that counts nowhere has no result, or null for a failure that ends the whole measurement: another model behind the name,
 * the person who stops it, a kernel that is gone.
 */
function whyUnknown(error: unknown): string | null {
  const { code, message } = error as { code?: unknown; message?: unknown };
  const isOfTrial = error instanceof LimitReached || code === "ERR_ABILITY_UNMEASURED";
  return isOfTrial ? String(message) : null;
}

/** The other ways to write an edit, when the one in use was not always right. They propose a profile and give no right. */
async function formatTrials(
  given: Measurement,
  plain: Tally | undefined,
  purse: Purse,
): Promise<FormatTrial[]> {
  if (plain === undefined) return [];
  const trials: FormatTrial[] = [];
  for (const format of otherFormats(given.editFormat, plain)) {
    let passed = 0;
    let attempts = 0;
    try {
      // The exercises of before, so that both formats had the same ones. One that is wrong is reason enough to stop.
      while (attempts < plain.attempts && passed === attempts) {
        const again = { task_family: "exact_edit", exercise: attempts } as const;
        const done = await one(given, purse, { editFormat: format }, again);
        attempts += 1;
        passed += done?.isRight === true ? 1 : 0;
      }
    } catch (error) {
      const why = whyUnknown(error);
      if (why === null) throw error;
      // All that counts is there already, and what broke this trial would break the next one.
      given.say(`· exact edits with the format ${format}: not known. ${why}`);
      break;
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
    for (const end of ends) {
      if (end.status === "rejected") throw end.reason;
      if (end.value.stoppedBy !== null) throw new BrokenOff(end.value.stoppedBy);
    }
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

/** What was paid, and what may still be used. The numbers of the receipt are counted by the kernel. */
class Purse {
  readonly #price: Measurement["model"]["info"]["price"];
  readonly #most: number | null;
  /** Dollars, or null when one run does not know what it cost: then nobody knows it for all of them. */
  #paid: number | null = 0;

  constructor({ model, mostDollars }: Measurement) {
    this.#price = model.info.price;
    this.#most = mostDollars;
  }

  /** The limits of one of `together` runs that begin now. */
  limitsFor({ time_limit_s, token_limit }: Omit<Limits, "cost">, together = 1): Limits {
    const cost = this.#price === null ? null : mostReserved(token_limit, this.#price);
    if (cost === null || this.#most === null) return { time_limit_s, token_limit, cost };
    if (this.#paid === null)
      throw new LimitReached(
        "the server does not say enough about what it used, so nobody knows how much is left of the money that you have allowed. Without --max-cost each exercise still has its own limit",
      );
    const left = this.#most - this.#paid;
    if (left <= 0) throw new LimitReached(NO_MONEY);
    return { time_limit_s, token_limit, cost: Math.min(cost, left / together) };
  }

  pay({ usage: { cost_usd } }: Attempted): void {
    this.#paid = this.#paid === null || cost_usd === null ? null : this.#paid + cost_usd;
  }
}

/** The most that all of it can use, if every exercise is asked and every one goes to its limit. */
export function mostOf(
  families: readonly ExamFamily[],
  atOnce: readonly number[],
): { readonly tokens: number; readonly seconds: number; readonly exercises: number } {
  const [edit] = families.filter(({ name }) => name === "exact_edit");
  const all = [
    ...families,
    ...(edit === undefined ? [] : [{ ...edit, attempts: 2 * edit.attempts }]),
  ];
  const sum = (value: (family: ExamFamily) => number) =>
    all.reduce((total, family) => total + family.attempts * value(family), 0);
  const speedRuns = atOnce.reduce((total, requests) => total + requests, 0);
  return {
    tokens: sum(({ token_limit }) => token_limit) + speedRuns * SPEED_LIMITS.token_limit,
    seconds: sum(({ time_limit_s }) => time_limit_s) + atOnce.length * SPEED_LIMITS.time_limit_s,
    exercises: families.reduce((total, { attempts }) => total + attempts, 0),
  };
}
