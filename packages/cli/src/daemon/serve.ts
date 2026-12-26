/**
 * The program of the lasting daemon: it takes the home's lease, writes its state and looks at the stop lock at a fixed interval, until a
 * stop asks it to end (plan §6.1 line 253). A look that comes late is written down as away: a sleep, a clock change or a stopped program
 * (`SleepWatch`). Nothing is recovered yet, because no channel runs in this program. It runs the jobs (`startJobs`). A kill of it, or of the
 * kernel, ends its lease with the connection.
 */
import { SystemClock } from "@harness/cron";
import { LATE_MS, LOOK_EVERY_MS, SleepWatch } from "@harness/gateways";
import type { KernelClient } from "@harness/protocol";
import { startJobs } from "./jobs.ts";
import { freeLock, HOME_LOCK, STOP_LOCK, takeLock } from "./lock.ts";
import { type DaemonState, writeState } from "./state.ts";

const OWNER = "daemon";

export interface ServeOptions {
  /** How often the program looks. Tests make it short. */
  readonly lookMs?: number;
  /** How much later than its interval a look must come to count as away. Tests make it short. */
  readonly lateMs?: number;
}

export type ServeEnd = "stopped" | "already_running";

/** `connection` is the system connection of the program: the lease and the stop lock are bound to it. */
export async function serve(
  connection: KernelClient,
  appHome: string,
  options: ServeOptions = {},
): Promise<ServeEnd> {
  const lookMs = options.lookMs ?? LOOK_EVERY_MS;
  if (!(await takeLock(connection, HOME_LOCK, OWNER))) return "already_running";
  const started_at = new Date().toISOString();
  let last_away: DaemonState["last_away"] = null;
  const save = (last_look_at: string): void => {
    const state: DaemonState = { pid: process.pid, started_at, last_look_at, last_away };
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
      const asked = !(await takeLock(connection, STOP_LOCK, `${OWNER}-look`));
      if (!asked) await freeLock(connection, STOP_LOCK, `${OWNER}-look`);
      const away = watch.look();
      const now = new Date().toISOString();
      if (away.kind === "sleep" || away.kind === "clock") {
        last_away = { kind: away.kind, ms: away.ms, at: now };
      }
      save(now);
      if (asked) return "stopped";
      await new Promise((done) => setTimeout(done, lookMs));
    }
  } finally {
    await jobs.stop();
    await freeLock(connection, HOME_LOCK, OWNER).catch(() => undefined);
  }
}
