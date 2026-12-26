/**
 * The program of the lasting daemon: it takes the home's lease, writes its state and looks at the stop lock at a fixed interval, until a
 * stop asks it to end (plan §13). A look that comes late is written down as away: a sleep, a clock change or a stopped program
 * (`SleepWatch`). Beside the looks it runs the jobs (`startJobs`), the nightly work (`nightPass`) and the channels that are switched on: the
 * `gateway` program as its child (`ChannelKeeper`). A kill of it, or of the kernel, ends its lease with the connection.
 */
import { SystemClock } from "@harness/cron";
import { isOn, LATE_MS, LOOK_EVERY_MS, SleepWatch } from "@harness/gateways";
import { type KernelClient, KernelError } from "@harness/protocol";
import { WHATSAPP } from "../work/flags.ts";
import { ChannelKeeper, type PauseRule } from "./channels.ts";
import { startJobs } from "./jobs.ts";
import { freeLock, HOME_LOCK, STOP_LOCK, takeLock } from "./lock.ts";
import { nightPass } from "./night.ts";
import { spawnGateway } from "./spawn.ts";
import { type DaemonState, writeState } from "./state.ts";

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
/** A look holds the lease for a moment: the program waits that long for it, instead of taking the look for a holder. */
const HOME_WAIT_MS = 5_000;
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

/** `connection` is the system connection of the program: the lease and the stop lock are bound to it. */
export async function serve(
  connection: KernelClient,
  appHome: string,
  options: ServeOptions = {},
): Promise<ServeEnd> {
  const lookMs = options.lookMs ?? LOOK_EVERY_MS;
  if (!(await takeLock(connection, HOME_LOCK, OWNER, HOME_WAIT_MS))) return "already_running";
  const started_at = new Date().toISOString();
  let last_away: DaemonState["last_away"] = null;
  let last_error: { readonly at: string; readonly code: string; readonly words: string } | null =
    null;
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
  let last_look_at = started_at;
  // The nightly work runs beside the looks, one pass at a time, and a stop ends it (its steps are kept by the kernel).
  const stopping = new AbortController();
  let nightRun: Promise<unknown> = Promise.resolve();
  let nightBusy = false;
  const startNight = (): void => {
    if (nightBusy || stopping.signal.aborted) return;
    nightBusy = true;
    nightRun = nightPass(appHome, { signal: stopping.signal })
      .catch((error: unknown) => {
        last_error = {
          at: new Date().toISOString(),
          code: error instanceof KernelError ? error.code : "ERR_NIGHT",
          words: String(error),
        };
      })
      .finally(() => {
        nightBusy = false;
      });
  };
  const save = (last_look_at: string): void => {
    const state: DaemonState = {
      pid: process.pid,
      started_at,
      last_look_at,
      last_away,
      last_error,
      channels: { whatsapp: keeper.state() },
    };
    writeState(appHome, state);
  };
  save(started_at);
  const watch = new SleepWatch(new SystemClock(), {
    intervalMs: lookMs,
    lateMs: options.lateMs ?? LATE_MS,
  });
  const jobs = startJobs(appHome, process.env, (line) => process.stderr.write(`${line}\n`));
  try {
    for (;;) {
      if (options.signal?.aborted === true) return "interrupted";
      const now = new Date().toISOString();
      try {
        const asked = !(await takeLock(connection, STOP_LOCK, `${OWNER}-look`));
        if (!asked) await freeLock(connection, STOP_LOCK, `${OWNER}-look`);
        const away = watch.look();
        if (away.kind === "sleep" || away.kind === "clock") {
          last_away = { kind: away.kind, ms: away.ms, at: now };
        }
        if (asked) return "stopped";
        await keeper.look();
        last_look_at = now;
        startNight();
      } catch (error) {
        // One look that failed (a busy kernel, a switch that cannot be read) is noted, and the next look goes on.
        if (lostConnection(error, connection)) throw error;
        last_error = {
          at: now,
          code: error instanceof KernelError ? error.code : "ERR_LOOK",
          words: String(error),
        };
      }
      save(last_look_at);
      await pause(lookMs, options.signal);
    }
  } finally {
    stopping.abort();
    // They end side by side. One that cannot end keeps neither the others nor the lease.
    await Promise.allSettled([jobs.stop(), nightRun, keeper.end()]);
    await freeLock(connection, HOME_LOCK, OWNER).catch(() => undefined);
  }
}
