/**
 * What the program writes for `status`: its process number, when it started and when it looked last. It says nothing about whether the
 * program runs. That is the kernel's lease, and `status` asks the lease.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChannelState } from "./channels.ts";
import type { Woken } from "./waking.ts";

export interface DaemonState {
  /** The last look that failed, and why. A failed look does not end the program: the next look goes on. */
  readonly last_error?: {
    readonly at: string;
    readonly code: string;
    readonly words: string;
  } | null;
  /** The channels that the program keeps, by name: `running`, the pid, the starts, and the pause before the next start. */
  readonly channels?: Readonly<Record<string, ChannelState>>;
  readonly pid: number;
  readonly started_at: string;
  readonly last_look_at: string;
  /** The last look that was away: a sleep, a clock change, or a stopped program. Null until one came. */
  readonly last_away: {
    readonly kind: "sleep" | "clock";
    readonly ms: number;
    readonly at: string;
  } | null;
  /** The last recovery after a sleep. One that is not done is finished by the next program. */
  readonly woken?: Woken | null;
  /** Since when away mode was on at the last look, or null. So a program that starts again knows that the battery has ended it meanwhile. */
  readonly away_since?: string | null;
}

const fileOf = (appHome: string): string => join(appHome, "daemon", "state.json");

export function writeState(appHome: string, state: DaemonState): void {
  const folder = join(appHome, "daemon");
  // Only this folder: a home that was removed is not made again by a program that is about to end.
  if (!existsSync(folder)) mkdirSync(folder, { mode: 0o700 });
  const file = fileOf(appHome);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** The last state that was written, or null when there is none yet. */
export function readState(appHome: string): DaemonState | null {
  try {
    return JSON.parse(readFileSync(fileOf(appHome), "utf8")) as DaemonState;
  } catch {
    // intentionally ignored: no state file means that no program has written one; the file is replaced whole by rename, so no half-written state is read.
    return null;
  }
}
