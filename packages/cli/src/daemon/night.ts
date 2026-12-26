/**
 * The nightly work of the lasting program (plan M6.5 point 3). Once a night, at the hour the person has set in `daemon.night_hour` (03:00
 * local when nothing is set), and when no run of the harness is at work, the engine's commands whose switches are on run one after the other,
 * each as a process of its own (`python -m harness_evolve`). The kernel keeps the state of each step, so a stop or a kill goes on at the step
 * that was not done. A step that fails waits, five minutes and then longer, and is tried three times at most; the other steps go on, and the
 * pruning of the ledger comes at the end in any case. Before each step the pass asks again whether a run is at work: when one is, the pass
 * ends there and goes on at a later look. Two programs of the night do it once: the kernel's lock.
 *
 * Not done here: `propose` and `prove` need a case, an arm of the model that the person has set and a critic. Nothing chooses them yet, so
 * the night says the missing condition once and does not start them. The record is kept in text flags of the kernel, not in the ledger: the
 * ledger's event kinds are a closed list with no night in it, which is a change of the kernel (Ring 0).
 */
import { isOn } from "@harness/gateways";
import { KernelClient } from "@harness/protocol";
import { type Answered, askPython } from "../trials/python.ts";
import {
  DEFAULT_NIGHT_HOUR,
  EVERY_MODEL,
  type FeatureFlag,
  HOMEOSTASIS,
  type KnownFlag,
  NIGHT_HOUR,
  OBSERVE,
  PROPOSE,
  RADAR,
  storedFlags,
  storeFlag,
} from "../work/flags.ts";
import { type PauseRule, pauseFor } from "./channels.ts";
import { freeLock, takeLock } from "./lock.ts";

const OWNER = "night";
export const NIGHT_LOCK = "night";
/** The end of a night: `{"d": the day, "e": when it ended}`. Kept by the kernel, not by a file. */
export const NIGHT_FLAG = "daemon.night";
/** The state of one step of a night, in `daemon.night.<step>`: `{"d": day, "s": state, "k": tries, "x": next try in ms, "l": last line}`. */
const stepFlag = (step: string): string => `${NIGHT_FLAG}.${step}`;
/** The tries of one step in one night. */
export const NIGHT_TRIES = 3;
/** The pauses between the tries: five minutes, doubling, at most an hour. */
export const NIGHT_RULE: PauseRule = {
  firstMs: 5 * 60_000,
  mostMs: 60 * 60_000,
  random: Math.random,
};
/** The switch of the engine's learning from the words of the person; the same name as in `python/harness_evolve/switches.py`. */
const CORRECTIONS = "learning.corrections";
const PRUNE = "prune";

export interface NightStep {
  readonly name: string;
  /** The step runs when one of these switches is on. */
  readonly switches: readonly string[];
  /** The words of the engine's command. Absent when the night cannot start the step yet. */
  readonly words?: readonly string[];
  /** Said once when the step is on and cannot start: what is missing. */
  readonly missing?: string;
}

/** In this order. `prune` (the kernel's `ledger.prune_expired`) comes after them in every night, whatever their switches. */
export const NIGHT_STEPS: readonly NightStep[] = [
  { name: "observe", switches: [OBSERVE], words: ["observe"] },
  { name: "learned", switches: [CORRECTIONS, PROPOSE], words: ["learned"] },
  { name: "rollout", switches: [PROPOSE], words: ["rollout"] },
  { name: "homeostasis", switches: [HOMEOSTASIS], words: ["homeostasis", "review"] },
  { name: "radar", switches: [RADAR], words: ["radar"] },
  {
    name: "propose",
    switches: [PROPOSE],
    missing: "propose waits: the night does not choose a case and an arm of the model yet",
  },
  {
    name: "prove",
    switches: [PROPOSE],
    missing:
      "prove waits: it needs a critic, the private tasks and an arm, which the night does not make yet",
  },
];
const EVERY_STEP: readonly string[] = [...NIGHT_STEPS.map(({ name }) => name), PRUNE];

type StepState = "done" | "told" | "wait" | "failed";
const STATES: readonly StepState[] = ["done", "told", "wait", "failed"];
const isState = (value: unknown): value is StepState => STATES.includes(value as StepState);

interface StepRow {
  readonly day: string;
  readonly state: StepState;
  readonly tries: number;
  /** When the next try may start, in milliseconds since the epoch; null when there is none. */
  readonly next: number | null;
  readonly last: string;
}

export type NightEnd =
  "held" | "not_idle" | "nothing_on" | "already_done" | "done" | "waiting" | "paused" | "stopped";

/** The engine's command as a process: its answer and what it says on the error output. A code of null means a signal ended it. */
export type Start = (words: readonly string[], signal: AbortSignal) => Promise<Answered>;

export const runEngine =
  (appHome: string): Start =>
  (words, signal) =>
    askPython({
      args: ["-m", "harness_evolve", ...words, "--app-home", appHome],
      io: {
        stdin: process.stdin,
        stdout: process.stdout,
        stderr: process.stderr,
        env: process.env,
        cwd: appHome,
        interrupted: signal,
      },
    });

export interface NightOptions {
  readonly signal: AbortSignal;
  readonly start?: Start;
  readonly say?: (line: string) => void;
  readonly now?: () => Date;
  readonly rule?: PauseRule;
}

/** One pass of the night. It opens its own connection, so that its lock is its own and ends with it. */
export async function nightPass(appHome: string, options: NightOptions): Promise<NightEnd> {
  const kernel = await KernelClient.connect({ appHome, as: "system" });
  try {
    if (!(await takeLock(kernel, NIGHT_LOCK, OWNER, 0))) return "held";
    try {
      return await nightWithLock(kernel, appHome, options);
    } finally {
      // intentionally ignored: the kernel frees this lock with its connection, which closes right after this block, so a failed release loses nothing.
      await freeLock(kernel, NIGHT_LOCK, OWNER).catch(() => undefined);
    }
  } finally {
    await kernel.close();
  }
}

async function nightWithLock(
  kernel: KernelClient,
  appHome: string,
  options: NightOptions,
): Promise<NightEnd> {
  const now = options.now ?? (() => new Date());
  const say = options.say ?? ((line: string) => process.stderr.write(`${line}\n`));
  const start = options.start ?? runEngine(appHome);
  const rule = options.rule ?? NIGHT_RULE;
  const book = await openBook(kernel);
  const key = nightDayOf(now(), hourOf(book));
  // The night of a day that is over, or of a later day (a clock set back), is not begun again.
  const end = endOf(book);
  const latest = latestDay(book);
  if ((end !== null && end.day >= key) || (latest !== null && latest > key)) return "already_done";

  const enabled: NightStep[] = [];
  for (const step of NIGHT_STEPS) if (await anyOn(kernel, step.switches)) enabled.push(step);
  const waiting: string[] = [];
  for (const step of enabled) {
    if (options.signal.aborted) return "stopped";
    const row = freshRow(rowOf(book, step.name), key);
    if (row !== null && (row.state === "done" || row.state === "told" || row.state === "failed")) {
      continue;
    }
    if (row !== null && row.next !== null && row.next > now().getTime()) {
      waiting.push(step.name);
      continue;
    }
    // A person goes first: before each step the pass asks again whether a run is at work.
    if (!(await isIdle(kernel))) return "not_idle";
    const tries = row?.tries ?? 0;
    if (step.words === undefined) {
      say(step.missing ?? `${step.name} waits`);
      await put(book, stepFlag(step.name), step.name, stepText(key, "told", tries, null, ""));
      continue;
    }
    const answer = await start(step.words, options.signal);
    // A step that has ended is kept before a stop is honoured, so that the next pass does not do it again.
    if (answer.code === 0) {
      await put(book, stepFlag(step.name), step.name, stepText(key, "done", tries, null, ""));
      if (options.signal.aborted) return "stopped";
      continue;
    }
    if (options.signal.aborted) return "stopped";
    const line = lastLine(answer.err);
    // A pause of the engine is no try: the step waits, and the pass ends, since the others would be paused as well.
    if (/\bERR_PAUSED\b/.test(answer.err)) {
      const next = now().getTime() + rule.firstMs;
      await put(book, stepFlag(step.name), step.name, stepText(key, "wait", tries, next, line));
      return "paused";
    }
    const count = tries + 1;
    if (count >= NIGHT_TRIES) {
      await put(book, stepFlag(step.name), step.name, stepText(key, "failed", count, null, line));
      say(`the night gave up on ${step.name} after ${count} tries: ${line}`);
      continue;
    }
    const pause = pauseFor(count, rule);
    await put(
      book,
      stepFlag(step.name),
      step.name,
      stepText(key, "wait", count, now().getTime() + pause, line),
    );
    say(`the night tries ${step.name} again in ${Math.round(pause / 1000)} s: ${line}`);
    waiting.push(step.name);
  }

  // The pruning comes in any case, once a night, also when no switch of the engine is on and when a step failed.
  const pruned = freshRow(rowOf(book, PRUNE), key);
  if (pruned?.state !== "done") {
    if (!(await isIdle(kernel))) return "not_idle";
    await kernel.call("ledger.prune_expired", {});
    await put(book, stepFlag(PRUNE), PRUNE, stepText(key, "done", 0, null, ""));
  }
  if (waiting.length > 0) return "waiting";
  if (enabled.length === 0) return "nothing_on";
  await put(
    book,
    NIGHT_FLAG,
    "the end of the night",
    JSON.stringify({ d: key, e: now().toISOString() }),
  );
  return "done";
}

/** The local day that a night belongs to: the night begins at the hour, so 02:59 is still the night of the day before. */
export function nightDayOf(at: Date, hour: number): string {
  const shifted = new Date(at.getTime());
  shifted.setHours(shifted.getHours() - hour);
  return localDayOf(shifted);
}

/** The next time the night begins: the hour of today if it is still to come, else the hour of tomorrow. */
export function nextNightAt(at: Date, hour: number): Date {
  const next = new Date(at.getTime());
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= at.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

const localDayOf = (at: Date): string => {
  const two = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};

async function anyOn(kernel: KernelClient, switches: readonly string[]): Promise<boolean> {
  for (const flag_id of switches) if (await isOn(kernel, { flag_id })) return true;
  return false;
}

async function isIdle(kernel: KernelClient): Promise<boolean> {
  const { runs } = await kernel.call("run.list", { open: true, limit: 1 });
  return runs.length === 0;
}

const lastLine = (err: string): string =>
  (err.trim().split("\n").at(-1) ?? "no reason").slice(0, 120);

/** The rows of the night as they are stored: one flag for the end and one for each step. */
interface Book {
  readonly kernel: KernelClient;
  readonly rows: Map<string, FeatureFlag>;
}

async function openBook(kernel: KernelClient): Promise<Book> {
  const rows = new Map<string, FeatureFlag>();
  for (const row of await storedFlags(kernel))
    if (row.model_id === EVERY_MODEL) rows.set(row.flag_id, row);
  return { kernel, rows };
}

function parsed(book: Book, flag_id: string): Record<string, unknown> | null {
  const value = book.rows.get(flag_id)?.value;
  if (value?.kind !== "text") return null;
  try {
    const data: unknown = JSON.parse(value.value);
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    // intentionally ignored: text that is not a JSON object is read as no record at all, as a row that was never written.
    return null;
  }
}

function rowOf(book: Book, step: string): StepRow | null {
  const data = parsed(book, stepFlag(step));
  if (data === null) return null;
  const { d, s, k, x, l } = data;
  if (typeof d !== "string" || !isState(s) || typeof k !== "number") return null;
  return {
    day: d,
    state: s,
    tries: k,
    next: typeof x === "number" ? x : null,
    last: typeof l === "string" ? l : "",
  };
}

function endOf(book: Book): { day: string; at: string } | null {
  const data = parsed(book, NIGHT_FLAG);
  if (data === null || typeof data.d !== "string" || typeof data.e !== "string") return null;
  return { day: data.d, at: data.e };
}

/** The latest day that any row of the night belongs to, or null when there is none. */
function latestDay(book: Book): string | null {
  const days = [endOf(book)?.day, ...EVERY_STEP.map((step) => rowOf(book, step)?.day)].filter(
    (day): day is string => day !== undefined,
  );
  return days.reduce<string | null>(
    (latest, day) => (latest === null || day > latest ? day : latest),
    null,
  );
}

const freshRow = (row: StepRow | null, day: string): StepRow | null =>
  row !== null && row.day === day ? row : null;

/** The hour the night begins, from the setting of the person; the default when nothing is set or the setting is not an hour. */
function hourOf(book: Book): number {
  const value = book.rows.get(NIGHT_HOUR)?.value;
  return value?.kind === "number" &&
    Number.isInteger(value.value) &&
    value.value >= 0 &&
    value.value <= 23
    ? value.value
    : DEFAULT_NIGHT_HOUR;
}

const knownText = (flag_id: string, what: string): KnownFlag => ({
  flag_id,
  what,
  off: { kind: "text", value: "" },
  problem: () => null,
});

const stepText = (
  day: string,
  state: StepState,
  tries: number,
  next: number | null,
  last: string,
): string => JSON.stringify({ d: day, s: state, k: tries, x: next, l: last });

async function put(book: Book, flag_id: string, what: string, text: string): Promise<void> {
  if (text.length > 256) throw new Error(`the record of ${what} is too long for its flag`);
  const flag = await storeFlag(
    book.kernel,
    knownText(flag_id, what),
    { kind: "text", value: text },
    EVERY_MODEL,
    book.rows.get(flag_id),
  );
  book.rows.set(flag_id, flag);
}

export interface NightStatus {
  readonly on: boolean;
  /** When the last night ended, or null. */
  readonly last_end: string | null;
  /** Whether the night of the current day has ended. */
  readonly done_today: boolean;
  /** The steps that failed for good in the current night. */
  readonly failed: readonly string[];
  /** When the next night begins, once the current one has ended; null while it has not. */
  readonly next: string | null;
  readonly hour: number;
}

/** What the status says of the nightly work: whether a switch of it is on, the end of the last night, the failed steps and the next night. */
export async function nightStatus(
  kernel: KernelClient,
  at: Date = new Date(),
): Promise<NightStatus> {
  const book = await openBook(kernel);
  const hour = hourOf(book);
  const day = nightDayOf(at, hour);
  const end = endOf(book);
  const ended = end !== null && end.day >= day;
  let on = false;
  for (const step of NIGHT_STEPS) if (await anyOn(kernel, step.switches)) on = true;
  const failed = NIGHT_STEPS.filter(
    (step) => freshRow(rowOf(book, step.name), day)?.state === "failed",
  ).map(({ name }) => name);
  return {
    on,
    last_end: end?.at ?? null,
    done_today: ended,
    failed,
    next: ended ? nextNightAt(at, hour).toISOString() : null,
    hour,
  };
}
