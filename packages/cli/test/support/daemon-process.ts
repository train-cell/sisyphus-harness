/** The lasting program of a home as a process of its own, started and killed by a test. It is never the one of the person. */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { PROGRAM } from "../../src/daemon/spawn.ts";
import { readState } from "../../src/daemon/state.ts";

/** Only a net: a program that is asked to end does so after its next look. */
const LAST_MS = 60_000;

export interface DaemonProcess {
  readonly child: ChildProcess;
  /** What it has written so far, for the message of a test that fails. */
  log(): string;
  /** As a power cut: nothing of it is cleaned up. */
  kill(): Promise<void>;
}

export interface DaemonPlace {
  /** Words that go before the program, such as the ones of a wall. The process stays the one of the program. */
  readonly behind?: readonly string[];
  /** The program of another installation. */
  readonly program?: string;
}

const ended = (child: ChildProcess): Promise<void> =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((done) => child.once("exit", () => done()));

export async function startDaemon(
  env: Readonly<Record<string, string>>,
  words: readonly string[] = [],
  { behind = [], program = PROGRAM }: DaemonPlace = {},
): Promise<DaemonProcess> {
  const { APP_HOME = "" } = env;
  const file = join(APP_HOME, `daemon-of-the-test-${process.hrtime.bigint()}.log`);
  const log = openSync(file, "a", 0o600);
  const all = [process.execPath, program, "daemon", "serve", "--look-ms", "200", ...words];
  const [first = "", ...rest] = [...behind, ...all];
  const child = spawn(first, rest, {
    // The clock of the test has to be the clock of the program: a night belongs to a local day.
    env: {
      PATH: process.env.PATH ?? "",
      TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...env,
    },
    stdio: ["ignore", log, log],
  });
  const read = () => readFileSync(file, "utf8");
  // It writes its state only when it holds the home.
  for (const until = Date.now() + LAST_MS; readState(APP_HOME)?.pid !== child.pid; ) {
    if (child.exitCode !== null || Date.now() > until)
      throw new Error(`the lasting program did not begin: ${read()}`);
    await new Promise((done) => setTimeout(done, 50));
  }
  const kill = async () => {
    // A test that fails while the program is stopped leaves a program that must end all the same: SIGKILL ends a stopped one too.
    child.kill("SIGKILL");
    await ended(child);
  };
  return { child, log: read, kill };
}

/**
 * The programs that this lasting program has started and that have `words` in their command. They are ours. Only numbers are asked of all programs:
 * the commands of a busy computer are longer than what a call gives back.
 */
export function programsOf({ child }: DaemonProcess, words: string): number[] {
  const list = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
  return list.split("\n").flatMap((line) => {
    const [pid = 0, ppid = 0] = line.trim().split(/\s+/).map(Number);
    return ppid === child.pid && commandOf(pid).includes(words) ? [pid] : [];
  });
}

/**
 * Kills the program at the end of a test, and waits for its channel, which then ends by itself. A channel that is still at its beginning would start a
 * kernel of its own for a home that is gone, and that one would read the battery of this computer. The program stands still while its channels are
 * looked up, so that it starts none meanwhile.
 */
export async function endWithChannels(daemon: DaemonProcess): Promise<void> {
  daemon.child.kill("SIGSTOP");
  const channels = programsOf(daemon, "bin.ts gateway");
  await daemon.kill();
  for (const pid of channels) await isGone(pid);
}

export const workersOf = (daemon: DaemonProcess): number[] => programsOf(daemon, "daemon worker");

/**
 * Waits until this program has ended. Nobody else waits for a worker whose lasting program is gone, and after its last line Node.js still
 * writes the compiled code of it into the home, which could not be removed then.
 */
export const isGone = (pid: number) =>
  expect
    .poll(() => execFileSync("ps", ["-axo", "pid="], { encoding: "utf8" }).split(/\s+/))
    .not.toContain(String(pid));

function commandOf(pid: number): string {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    // intentionally ignored: it has ended since the list was made, so it is no worker that is at work
    return "";
  }
}
