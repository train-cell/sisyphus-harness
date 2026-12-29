/**
 * The program of the lasting daemon: it takes the home's lease, writes its state and looks at the stop lock at a fixed interval, until a
 * stop asks it to end (plan §13). A look that comes late means a sleep, a clock change or a stopped program, and then the recovery comes
 * before everything else (`Waking`). Beside the looks it runs the jobs (`startJobs`), the nightly work (`nightPass`) and the channels that are
 * switched on: the `gateway` program as its child (`ChannelKeeper`). A kill of it, or of the kernel, ends its lease with the connection.
 */
import { type Call, languageOf as languageOfText, SystemClock } from "@harness/cron";
import { isOn, LATE_MS, LOOK_EVERY_MS } from "@harness/gateways";
import { type KernelClient, KernelError } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { awayWordsOf } from "../away/words.ts";
import { messageOf } from "../cause.ts";
import { languageOf } from "../history/language.ts";
import { WHATSAPP } from "../work/flags.ts";
import { ALERTS } from "../work/job-wish.ts";
import { forgetOldRecordings } from "../work/old-recordings.ts";
import { AwayWatch } from "./away-watch.ts";
import { ChannelKeeper, type PauseRule, pauseFor } from "./channels.ts";
import { startJobs } from "./jobs.ts";
import { freeLock, HOME_LOCK, isHeld, STOP_LOCK, takeLock } from "./lock.ts";
import { NIGHT_RULE, nightPass } from "./night.ts";
import { spawnGateway, trimLog } from "./spawn.ts";
import { type DaemonState, readState, writeState } from "./state.ts";
import { Waking } from "./waking.ts";
import { expiredOf, missedSince, openAsks, tellPerson } from "./waking-ports.ts";
import { wakingText } from "./waking-words.ts";

const OWNER = "daemon";
/** The codes that say the connection to the kernel is gone for good: the program ends with them. Any other failure of one look is noted. */
const LOST = new Set([
  "ERR_CONNECTION_LOST",
  "ERR_CLOSED",
  "ERR_STALE_LEASE",
  "ERR_KERNEL_NOT_RUNNING",
]);
const lostConnection = (error: unknown, connection: KernelClient): boolean =>
  connection.closed || (error instanceof KernelError && LOST.has(error.code));
/**
 * What is not done at each look, in looks. The questions, away mode, the size of the log and the end of old recordings: each fifth. The state,
 * when nothing but the time has changed: each tenth. The night: once in sixty, because a pass opens a connection and reads all switches.
 */
const ASK_LOOKS = 5;
const STATE_LOOKS = 10;
const NIGHT_LOOKS = 60;
/** So long the jobs wait for the channel after a sleep. It goes on trying after that. */
const WAKE_CHANNEL_MS = 120_000;
const LETTERS = 300;
const FIRST_PAUSE_MS = 5_000;
const MOST_PAUSE_MS = 300_000;

export interface ServeOptions {
  /** How often the program looks. Tests make it short. */
  readonly lookMs?: number;
  /** How much later than its interval a look must come to count as away. Tests make it short. */
  readonly lateMs?: number;
  /** The first pause before a channel starts again after an exit, and the most. Tests make them short. */
  readonly channelFirstMs?: number;
  readonly channelMostMs?: number;
  /** No random part in the pauses: for tests. */
  readonly channelSteady?: boolean;
  /** The project in which the channels work (the folder in which `daemon start` was run). */
  readonly project?: string;
  /** Asked by the system or the person (Ctrl-C, SIGTERM, SIGHUP): the program ends at once, also in the pause between two looks. */
  readonly signal?: AbortSignal;
}

export type ServeEnd = "stopped" | "already_running" | "interrupted";

/** A pause that ends early when the signal comes: the listener is taken away when the pause ends, so that no look leaves one behind. */
const pause = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((done) => {
    if (signal?.aborted === true) return done();
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });

/** `connection` is the system connection of the program: the lease is bound to it, and the stop lock is looked at on it. */
export async function serve(
  connection: KernelClient,
  appHome: string,
  options: ServeOptions = {},
): Promise<ServeEnd> {
  const lookMs = options.lookMs ?? LOOK_EVERY_MS;
  if (!(await takeLock(connection, HOME_LOCK, OWNER))) return "already_running";
  // What the program before this one has left: a recovery that is not done, and an away mode that was on.
  const before = readState(appHome);
  const started_at = new Date().toISOString();
  let last_look_at = started_at;
  let last_away: DaemonState["last_away"] = null;
  let last_error: NonNullable<DaemonState["last_error"]> | null = null;
  const noted = (error: unknown, code: string): void => {
    last_error = {
      at: new Date().toISOString(),
      code: error instanceof KernelError ? error.code : code,
      words: oneLine(messageOf(error), LETTERS),
    };
  };
  const mostMs = options.channelMostMs ?? MOST_PAUSE_MS;
  const rule: PauseRule = {
    firstMs: options.channelFirstMs ?? FIRST_PAUSE_MS,
    mostMs,
    random: options.channelSteady === true ? () => 0.5 : Math.random,
  };
  const project = options.project ?? appHome;
  const keeper = new ChannelKeeper({
    isOn: () => isOn(connection, WHATSAPP),
    start: () => spawnGateway(appHome, project),
    rule,
    longRunMs: mostMs,
  });
  const call: Call = connection.call.bind(connection);
  const language = languageOf(process.env);

  // One watch for the whole program: whoever looks first after a sleep begins the recovery, and nobody else begins anything before it is done.
  const waking = new Waking(
    {
      clock: new SystemClock(),
      intervalMs: lookMs,
      lateMs: options.lateMs ?? LATE_MS,
      onAway: ({ kind, ms }, at) => {
        last_away = { kind, ms, at };
      },
      channels: (sleptMs) => keeper.wake(sleptMs, WAKE_CHANNEL_MS),
      jobs: () => jobs.look(),
      missedSince: (since, told) => missedSince(call, since, told),
      expired: (asks) => expiredOf(call, asks),
      tell: (woken) => {
        const names = [...woken.skipped.map(({ name }) => name), ...woken.expired].join(" ");
        const text = wakingText(woken, language === "el" ? "el" : languageOfText(names));
        return tellPerson(call, { kind: "wake_summary", about: woken.at, text });
      },
      keep: () => save(),
      onProblem: (step, error) => noted(error, `ERR_WAKE_${step.toUpperCase()}`),
    },
    before?.woken ?? null,
  );
  const away = new AwayWatch(
    call,
    (since, machine) => {
      const words = awayWordsOf(language);
      const text = words.endedByBattery(words.battery(machine));
      return tellPerson(call, { kind: "away_ended", about: since, text });
    },
    before?.away_since ?? null,
  );

  // The nightly work runs beside the looks, one pass at a time, and a stop ends it (its steps are kept by the kernel).
  const stopping = new AbortController();
  let nightRun: Promise<unknown> = Promise.resolve();
  let isNight = false;
  let nightFaults = 0;
  let nightNotBefore = 0;
  const startNight = (): void => {
    if (isNight || waking.isBusy || stopping.signal.aborted) return;
    if (performance.now() < nightNotBefore) return;
    isNight = true;
    nightRun = nightPass(appHome, { signal: stopping.signal })
      .then(() => {
        nightFaults = 0;
        nightNotBefore = performance.now() + NIGHT_LOOKS * lookMs;
      })
      .catch((error: unknown) => {
        // Whatever stands in its way stands there a second later too, so it is asked again after a while and not all night long.
        nightFaults += 1;
        nightNotBefore = performance.now() + pauseFor(nightFaults, NIGHT_RULE);
        noted(error, "ERR_NIGHT");
      })
      .finally(() => {
        isNight = false;
      });
  };

  let written = "";
  let writtenAt = Number.NEGATIVE_INFINITY;
  /** Each change is written at once. The time of the last look alone is written now and then: a file each second for weeks is wear for nothing. */
  const write = (): void => {
    const state: Omit<DaemonState, "last_look_at"> = {
      ...{ pid: process.pid, started_at, last_away, last_error },
      channels: { whatsapp: keeper.state() },
      woken: waking.woken,
      away_since: away.since,
    };
    const text = JSON.stringify(state);
    if (text === written && performance.now() < writtenAt + STATE_LOOKS * lookMs) return;
    writeState(appHome, { ...state, last_look_at });
    [written, writtenAt] = [text, performance.now()];
  };
  /** A state that cannot be written, as on a full disk, ends nothing: the jobs and the channel go on, and the next look tries it again. */
  const save = (): void => {
    try {
      write();
    } catch (error) {
      noted(error, "ERR_STATE");
    }
  };
  const jobs = startJobs(appHome, process.env, (line) => process.stderr.write(`${line}\n`), {
    before: async () => {
      waking.look();
      await waking.settled();
    },
    // A look that has begun before the sleep comes here too, so it asks the watch first.
    isToldElsewhere: (channel) => {
      waking.look();
      return waking.isBusy && channel === ALERTS;
    },
  });
  let looks = 0;
  try {
    // The first state is not passed over: whoever starts this program waits for it.
    write();
    for (;;) {
      if (options.signal?.aborted === true) return "interrupted";
      try {
        const isAsked = await isHeld(connection, STOP_LOCK);
        waking.look();
        if (isAsked) return "stopped";
        await keeper.look();
        if (looks % ASK_LOOKS === 0) {
          waking.remember(await openAsks(call));
          await away.look();
          trimLog(appHome);
          await forgetOldRecordings(appHome);
        }
        looks += 1;
        last_look_at = new Date().toISOString();
        startNight();
      } catch (error) {
        // One look that failed (a busy kernel, a switch that cannot be read) is noted, and the next look goes on.
        if (lostConnection(error, connection)) throw error;
        noted(error, "ERR_LOOK");
      }
      save();
      await pause(lookMs, options.signal);
    }
  } finally {
    stopping.abort();
    // They end side by side. One that cannot end keeps neither the others nor the lease.
    await Promise.allSettled([jobs.stop(), waking.stop(), nightRun, keeper.close()]);
    // intentionally ignored: the kernel frees the home lock with its connection, which ends with the program, so a failed release loses nothing.
    await freeLock(connection, HOME_LOCK, OWNER).catch(() => undefined);
  }
}
