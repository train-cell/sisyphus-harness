/**
 * The nightly work of the lasting program (plan M6.5 point 3). Once a night, at the hour the person has set in `daemon.night_hour` (03:00
 * local when nothing is set), and when no run of the harness is at work, the engine's commands whose switches are on run one after the other,
 * each as a process of its own (`python -m harness_evolve`). The kernel keeps the state of each step, so a stop or a kill goes on at the step
 * that was not done. A step that fails, that cannot start or that takes too long waits, five minutes and then longer, and is tried three
 * times at most; the other steps go on, and the pruning of the ledger comes at the end in any case. A person goes first: before each step and
 * while it works the pass asks whether a run is at work. When one is, the step is stopped, which is no try, and a later look goes on with it.
 *
 * One night has a time that its steps may work together (`daemon.night_minutes`, four hours when nothing is set), and that is the limit of each
 * step: it gets an equal share of what is left, and what it leaves is for the steps after it. So one step that hangs takes no night from the
 * others. When the time is used the night is over, and the next one goes on with the steps that have not ended: the engine keeps what it did.
 * Two programs of the night do it once: the kernel's lock.
 *
 * The last step is `improve`: the engine carries one change as far as it goes (`python -m harness_evolve night`). It chooses what is next, and this
 * program gives it the models of the person (`night-hands.ts`). It gets what the others leave of the night, and a proof takes several nights.
 * Its record is a file of its own (`night-record.ts`). The record of the steps is kept in text flags of the kernel, not in the ledger: the
 * ledger's event kinds are a closed list with no night in it, which is a change of the kernel (Ring 0).
 */
import { isOn, LATE_MS } from "@harness/gateways";
import { KernelClient } from "@harness/protocol";
import { OWN_TOOL_FLAGS } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { messageOf } from "../cause.ts";
import { ENGINE_SESSION } from "../history/trial.ts";
import { localDayOf } from "../local-day.ts";
import { waitsForMemory } from "../team/in-memory.ts";
import { type Answered, askPython } from "../trials/python.ts";
import {
  EVERY_MODEL,
  type FeatureFlag,
  HOMEOSTASIS,
  type KnownFlag,
  OBSERVE,
  PROPOSE,
  RADAR,
  storedFlags,
  storeFlag,
} from "../work/flags.ts";
import { type PauseRule, pauseFor } from "./channels.ts";
import { improving, sayCurated, sayImproved, tellMorning } from "./improve.ts";
import { freeLock, takeLock } from "./lock.ts";
import {
  NIGHT_DOLLARS,
  NIGHT_HOUR,
  NIGHT_MINUTES,
  nightDollars,
  nightHour,
  nightMinutes,
} from "./night-settings.ts";
import { keptEnvironment } from "./spawn.ts";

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
/** The time that the steps of a night have worked, in `daemon.night.used`: `{"d": day, "u": ms}`. */
const USED_FLAG = `${NIGHT_FLAG}.used`;
/**
 * So long a step may take to end once it was told to. A person who comes back waits for it at most this long and one look. It is longer than the
 * five seconds that the engine gives to an arm of its own, so that the engine is not killed before it has ended what it started.
 */
const END_MS = 8_000;
/** How often the pass looks for a person while a step works. */
const WATCH_MS = 2_000;
/**
 * A run that has given no sign of life for so long is not at work: its program is gone, or it waits for somebody. The kernel counts the runs of
 * a person in the same way. Without this, one run that was left behind would keep every night away.
 */
const SILENT_MS = 15 * 60_000;
const AT_WORK: ReadonlySet<string> = new Set(["accepted", "queued", "running", "verifying"]);
/** What the text of a flag holds, and what is kept of the last line of a step, in signs. */
const MOST_TEXT = 256;
const LINE = 120;
/** The switch of the engine's learning from the words of the person; the same name as in `python/harness_evolve/switches.py`. */
const CORRECTIONS = "learning.corrections";
const PRUNE = "prune";
export interface NightStep {
  readonly name: string;
  /** The step runs when one of these switches is on. */
  readonly switches: readonly string[];
  /** The words of the engine's command. */
  readonly words: readonly string[];
  /** It writes down what it did under the name of the night, and the person hears of it in the morning (`curated.ts`). */
  readonly isTold?: true;
}

/** Carries one change of the harness as far as it goes. It is the last one, because the others end soon and it takes what they leave. */
export const IMPROVE: NightStep = { name: "improve", switches: [PROPOSE], words: ["night"] };
/** In this order. `prune` (the kernel's `ledger.prune_expired`) comes after them in every night, whatever their switches. */
export const NIGHT_STEPS: readonly NightStep[] = [
  // An ability that was missing in two tasks is told in the morning, once (plan §13, function 4).
  { name: "observe", switches: [OBSERVE], words: ["observe"], isTold: true },
  { name: "learned", switches: [CORRECTIONS, PROPOSE], words: ["learned"] },
  { name: "rollout", switches: [PROPOSE], words: ["rollout"] },
  { name: "homeostasis", switches: [HOMEOSTASIS], words: ["homeostasis", "review"] },
  // The account of the skills is the curator's (plan §9.3), and for the person it is the same account. It puts nothing away that nobody has counted.
  { name: "skills", switches: [HOMEOSTASIS], words: ["skills"], isTold: true },
  // Whoever lets the model keep notes gets notes that say the same. It only proposes, and what it proposes waits for a yes as those do.
  { name: "notes", switches: [OWN_TOOL_FLAGS.note.flag_id], words: ["notes"], isTold: true },
  { name: "radar", switches: [RADAR], words: ["radar"] },
  IMPROVE,
];
const EVERY_STEP: readonly string[] = [...NIGHT_STEPS.map(({ name }) => name), PRUNE];

type StepState = "done" | "wait" | "failed";
const STATES: readonly StepState[] = ["done", "wait", "failed"];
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
  (appHome: string, onLine?: (line: string) => void): Start =>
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
      // The engine ends with this program, also when this one is killed: a step that nobody watches would work beside the next night.
      isTied: true,
      // The critic is a command of this program, and it finds the home there.
      env: { ...keptEnvironment(process.env), APP_HOME: appHome },
      graceMs: END_MS,
      ...(onLine === undefined ? {} : { onLine }),
    });

export interface NightOptions {
  readonly signal: AbortSignal;
  readonly start?: Start;
  readonly say?: (line: string) => void;
  readonly now?: () => Date;
  readonly rule?: PauseRule;
  /** The time of one night in place of the setting of the person, and how often a person is looked for. Tests make both short. */
  readonly nightMs?: number;
  readonly watchMs?: number;
  /** The running clock of this program, in milliseconds. */
  readonly monotonicMs?: () => number;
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
  const latest = latestDay(book, mostDay(now(), hourOf(book)));
  if (isOver(end, key, mostDay(now(), hourOf(book))) || (latest !== null && latest > key))
    return "already_done";

  const enabled: NightStep[] = [];
  for (const step of NIGHT_STEPS) if (await anyOn(kernel, step.switches)) enabled.push(step);
  const nightMs = options.nightMs ?? minutesOf(book) * 60_000;
  const waiting: string[] = [];
  const unfinished: string[] = [];
  for (const step of enabled) {
    if (options.signal.aborted) return "stopped";
    const row = freshRow(rowOf(book, step.name), key);
    if (row?.state === "done" || row?.state === "failed") continue;
    if (row !== null && row.next !== null && row.next > now().getTime()) {
      waiting.push(step.name);
      continue;
    }
    // A person goes first: before each step the pass asks again whether a run is at work.
    const inTheWay = await whyWait(kernel);
    if (inTheWay === "person") return "not_idle";
    // Only this step keeps the computer busy for hours. The others and the pruning come also while memory is short.
    if (inTheWay === "computer" && step === IMPROVE) {
      waiting.push(step.name);
      continue;
    }
    const tries = row?.tries ?? 0;
    const left = leftOf(book, key, nightMs);
    if (left === 0) {
      unfinished.push(step.name);
      continue;
    }
    const others = enabled.filter(({ name }) => name !== step.name && isOpen(book, name, key));
    // Whether another model is in memory is asked only before the work: in the middle of it that can be one of its own.
    let isHeld = false;
    const mustWait = async () => {
      isHeld = (await waitsForMemory(appHome)).length > 0;
      return isHeld;
    };
    const begin =
      step === IMPROVE ? improving({ appHome, kernel, start, night: key, mustWait }) : start;
    const stepWords = step.isTold === true ? [...step.words, "--night", key] : step.words;
    const { answer, why, workedMs } = await work(kernel, begin, stepWords, {
      ...options,
      stepMs: Math.ceil(left / (others.length + 1)),
      isHeavy: step === IMPROVE,
    });
    // A pass that is killed forgets only the time of the step that it was at.
    const used = Math.ceil(usedOf(book, key) + workedMs);
    await put(book, USED_FLAG, "the used time", JSON.stringify({ d: key, u: used }));
    // Something is to be tried, and that is no try yet.
    if (isHeld) {
      waiting.push(step.name);
      continue;
    }
    // A step that has ended is kept before a stop is honoured, so that the next pass does not do it again.
    if (answer.code === 0) {
      await put(book, stepFlag(step.name), step.name, stepText(key, "done", tries, null, ""));
      if (step === IMPROVE) sayImproved(appHome, key, say);
      if (options.signal.aborted) return "stopped";
      continue;
    }
    if (options.signal.aborted) return "stopped";
    if (why === "person") return "not_idle";
    if (why === "computer" || why === "owner") {
      waiting.push(step.name);
      continue;
    }
    // A proof takes longer than one night. That is no try, and the engine goes on with it where it was.
    if (why === "late" && step === IMPROVE) {
      unfinished.push(step.name);
      continue;
    }
    const line = why === "late" ? "it used up its share of the night" : lastLine(answer.err);
    // A pause of the engine is no try: the step waits, and the pass ends, since the others would be paused as well.
    if (/\bERR_PAUSED\b/.test(answer.err)) {
      const next = now().getTime() + rule.firstMs;
      await put(book, stepFlag(step.name), step.name, stepText(key, "wait", tries, next, line));
      if (step !== IMPROVE) return "paused";
      waiting.push(step.name);
      continue;
    }
    const count = tries + 1;
    if (count >= NIGHT_TRIES) {
      await put(book, stepFlag(step.name), step.name, stepText(key, "failed", count, null, line));
      say(`the night gave up on ${step.name} after ${count} tries: ${oneLine(line, LINE)}`);
      continue;
    }
    const pause = pauseFor(count, rule);
    await put(
      book,
      stepFlag(step.name),
      step.name,
      stepText(key, "wait", count, now().getTime() + pause, line),
    );
    say(
      `the night tries ${step.name} again in ${Math.round(pause / 1000)} s: ${oneLine(line, LINE)}`,
    );
    waiting.push(step.name);
  }

  // The pruning comes in any case, once a night, also when no switch of the engine is on and when a step failed.
  const pruned = freshRow(rowOf(book, PRUNE), key);
  if (pruned?.state !== "done") {
    if ((await whyWait(kernel)) === "person") return "not_idle";
    await kernel.call("ledger.prune_expired", {});
    await put(book, stepFlag(PRUNE), PRUNE, stepText(key, "done", 0, null, ""));
  }
  if (leftOf(book, key, nightMs) > 0) {
    if (waiting.length > 0) return "waiting";
  } else {
    unfinished.push(...waiting.filter((name) => !unfinished.includes(name)));
    if (unfinished.length > 0)
      say(
        `the night has used its ${Math.ceil(nightMs / 60_000)} minutes: ${unfinished.join(", ")} goes on in the next night`,
      );
  }
  if (enabled.length === 0) return "nothing_on";
  if (enabled.some(({ isTold }) => isTold === true)) sayCurated(appHome, key, say);
  await tellMorning(kernel.call.bind(kernel), appHome, key, now(), enabled.includes(IMPROVE));
  await put(
    book,
    NIGHT_FLAG,
    "the end of the night",
    JSON.stringify({ d: key, e: now().toISOString() }),
  );
  return "done";
}

/** What goes before the work of the night: a person at work, or a computer that is short of memory, too hot, on a low battery or asleep. */
type InTheWay = "person" | "computer";
/** Why a step was told to end, or null when it ended by itself. `owner`: a yes with which it began does not hold any more. */
type Told = InTheWay | "owner" | "late" | null;

/**
 * One step from its start to its end. A person who begins to work, or the limit of the step, stops it as a stop of the program does. Its time is
 * counted from look to look, and one look counts for two at most: on this kind of computer the running clock may go on through a sleep, and a night
 * in which the computer slept has not worked.
 */
async function work(
  kernel: KernelClient,
  start: Start,
  words: readonly string[],
  {
    signal,
    stepMs,
    watchMs = WATCH_MS,
    monotonicMs = () => performance.now(),
    now = () => new Date(),
    isHeavy,
  }: NightOptions & { readonly stepMs: number; readonly isHeavy: boolean },
): Promise<{ readonly answer: Answered; readonly why: Told; readonly workedMs: number }> {
  const ending = new AbortController();
  let why: Told = null;
  const tell = (reason: Exclude<Told, null>) => {
    why ??= reason;
    ending.abort();
  };
  const every = Math.min(watchMs, Math.ceil(stepMs / 10));
  let workedMs = 0;
  let last = monotonicMs();
  const count = () => {
    const at = monotonicMs();
    workedMs += Math.min(at - last, 2 * every);
    last = at;
  };
  let lastWall = now().getTime();
  let isLooking = false;
  const allowed = isHeavy ? await allowedBy(kernel) : 0;
  const watch = setInterval(() => {
    count();
    if (workedMs >= stepMs) tell("late");
    // After a sleep the answer of the model is lost, and a proof would count that as a failure. A stopped attempt is made again.
    const wall = now().getTime();
    if (isHeavy && wall - lastWall > every + LATE_MS) tell("computer");
    lastWall = wall;
    if (isLooking) return;
    isLooking = true;
    void whyWait(kernel)
      .then(async (reason) => {
        if (reason === "person" || (reason === "computer" && isHeavy)) tell(reason);
        // The engine asks for it only between two attempts, and one attempt can take three quarters of an hour.
        else if (isHeavy && (await allowedBy(kernel)) < allowed) tell("owner");
      })
      // intentionally ignored: a kernel that is busy says nothing about a person. The next look asks again.
      .catch(() => undefined)
      .finally(() => {
        isLooking = false;
      });
  }, every);
  try {
    const answer = await start(words, AbortSignal.any([signal, ending.signal])).catch(
      // A program that cannot be started counts as a step that failed. Otherwise each look would try it again, all night.
      (error: unknown): Answered => ({ code: null, out: "", err: messageOf(error) }),
    );
    count();
    return { answer, why, workedMs };
  } finally {
    clearInterval(watch);
  }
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

async function anyOn(kernel: KernelClient, switches: readonly string[]): Promise<boolean> {
  for (const flag_id of switches) if (await isOn(kernel, { flag_id })) return true;
  return false;
}

/** What of the computer stops work that goes on for hours. Its load does not: the model that answers is what keeps it busy (plan J1). */
const STOPS_WORK: ReadonlySet<string> = new Set([
  ...["memory", "memory_unknown", "battery", "battery_unknown", "heat"],
]);

/**
 * What stands in the way of the night now, or null. A run of a person or a job at work comes first. The runs of the engine itself do not count: a
 * step would stop because of its own.
 */
async function whyWait(kernel: KernelClient): Promise<InTheWay | null> {
  const { machine } = await kernel.call("kernel.resource_status", {});
  if (machine.foreground_runs > 0) return "person";
  const { runs } = await kernel.call("run.list", { open: true, origin_id: "cron_run", limit: 100 });
  const isAtWork = runs.some(
    ({ session_id, state, updated_at }) =>
      session_id !== ENGINE_SESSION &&
      AT_WORK.has(state) &&
      Math.abs(Date.now() - Date.parse(updated_at)) < SILENT_MS,
  );
  if (isAtWork) return "person";
  return machine.background_waits_for.some((reason) => STOPS_WORK.has(reason)) ? "computer" : null;
}

/** What the owner allows the step that tries a change: so many dollars, and less than nothing while changes are switched off. */
async function allowedBy(kernel: KernelClient): Promise<number> {
  const { evolution_enabled, growth_enabled } = await kernel.call("guards.killswitch_status", {});
  const rows = (await storedFlags(kernel)).filter(({ model_id }) => model_id === EVERY_MODEL);
  const setTo = (flag_id: string) => rows.find((row) => row.flag_id === flag_id)?.value;
  const isAllowed = (evolution_enabled || growth_enabled) && setTo(PROPOSE)?.value === true;
  return isAllowed ? nightDollars(setTo(NIGHT_DOLLARS.flag_id)) : -1;
}

const lastLine = (err: string): string => err.trim().split("\n").at(-1) || "no reason";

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

/**
 * The latest day that a record is believed for: tomorrow. A clock that was set back, or a zone to the west, puts the last night one day ahead at
 * most. A later day was written by a clock that was wrong, and believing it would keep every night away until that day.
 */
const mostDay = (at: Date, hour: number): string => {
  const tomorrow = new Date(at.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  return nightDayOf(tomorrow, hour);
};

const isOver = (end: { readonly day: string } | null, day: string, most: string): boolean =>
  end !== null && end.day >= day && end.day <= most;

/** The latest day that any row of the night belongs to, up to `most`, or null when there is none. */
function latestDay(book: Book, most: string): string | null {
  const days = [endOf(book)?.day, ...EVERY_STEP.map((step) => rowOf(book, step)?.day)].filter(
    (day): day is string => day !== undefined && day <= most,
  );
  return days.reduce<string | null>(
    (latest, day) => (latest === null || day > latest ? day : latest),
    null,
  );
}

/** Whether a step of this night still has work to do. */
const isOpen = (book: Book, step: string, day: string): boolean => {
  const state = freshRow(rowOf(book, step), day)?.state;
  return state === undefined || state === "wait";
};

const freshRow = (row: StepRow | null, day: string): StepRow | null =>
  row !== null && row.day === day ? row : null;

/** The hour the night begins, from the setting of the person. */
const hourOf = (book: Book): number => nightHour(book.rows.get(NIGHT_HOUR.flag_id)?.value);

/** How long one night may work, from the setting of the person. */
const minutesOf = (book: Book): number => nightMinutes(book.rows.get(NIGHT_MINUTES.flag_id)?.value);

/** How long the steps of this night have worked, in milliseconds. */
function usedOf(book: Book, day: string): number {
  const { d, u } = parsed(book, USED_FLAG) ?? {};
  return d === day && typeof u === "number" && u > 0 ? u : 0;
}

/** What is left of the time of this night. A last hundredth is nothing: no step gets anywhere in it. */
function leftOf(book: Book, day: string, nightMs: number): number {
  const left = nightMs - usedOf(book, day);
  return left < nightMs / 100 ? 0 : left;
}

const knownText = (flag_id: string, what: string): KnownFlag => ({
  flag_id,
  what,
  off: { kind: "text", value: "" },
  problem: () => null,
});

/** The record of a step. Its last line is cut until the whole record fits, because a sign can be six signs long in it. */
function stepText(
  day: string,
  state: StepState,
  tries: number,
  next: number | null,
  last: string,
): string {
  for (let most = LINE; ; most = Math.floor(most / 2)) {
    const l = most === 0 ? "" : oneLine(last, most);
    const text = JSON.stringify({ d: day, s: state, k: tries, x: next, l });
    if (text.length <= MOST_TEXT || most === 0) return text;
  }
}

async function put(book: Book, flag_id: string, what: string, text: string): Promise<void> {
  if (text.length > MOST_TEXT) throw new Error(`the record of ${what} is too long for its flag`);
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
  /** The steps that the night had no more time for. The next night goes on with them. */
  readonly unfinished: readonly string[];
  /** When the next night begins, once the current one has ended; null while it has not. */
  readonly next: string | null;
  readonly hour: number;
  /** So many minutes one night may work. */
  readonly minutes: number;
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
  const ended = isOver(end, day, mostDay(at, hour));
  const enabled: NightStep[] = [];
  for (const step of NIGHT_STEPS) if (await anyOn(kernel, step.switches)) enabled.push(step);
  const failed = NIGHT_STEPS.filter(
    (step) => freshRow(rowOf(book, step.name), day)?.state === "failed",
  ).map(({ name }) => name);
  return {
    on: enabled.length > 0,
    last_end: end?.at ?? null,
    done_today: ended,
    failed,
    unfinished: enabled
      .filter(({ name }) => ended && isOpen(book, name, end?.day ?? day))
      .map(({ name }) => name),
    next: ended ? nextNightAt(at, hour).toISOString() : null,
    hour,
    minutes: minutesOf(book),
  };
}
