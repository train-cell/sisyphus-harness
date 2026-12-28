/**
 * ensureKernel (decision 0002, "$APP_HOME" and "Start, stop and the lock"). It finds the kernel that runs for an app
 * home, or starts the binary and waits for its socket. Callers in this process that ask at the same time share one
 * start. Callers in other processes are held back by the kernel's own lock: a second start attaches to the running
 * kernel and exits. Nothing here deletes a socket or a lock: a leftover socket is the kernel's to remove.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { DEFAULT_CONNECT_DEADLINE_MS, KernelClient } from "./client.ts";
import { KernelError } from "./errors.ts";
import { assertSocketPath } from "./wire.ts";

export interface EnsureOptions {
  readonly appHome: string;
  /** The kernel binary. Defaults to the value of HARNESS_KERNEL_BIN. */
  readonly binary?: string;
  /**
   * How long to wait for the socket after a start. Default one minute. A program that has ended and said why is not waited for. After one
   * that has ended for another kernel, which holds the lock or runs already, that one has ten seconds to answer.
   */
  readonly deadlineMs?: number;
  /**
   * A kernel that this call starts stops after this many seconds without a client. Default 30 minutes; 0 keeps it
   * running. A worker keeps a connection, so a kernel never stops below a run that somebody works on.
   */
  readonly idleExitSeconds?: number;
  /** Starts the binary. Tests replace it to count the starts. */
  readonly spawn?: (binary: string, args: string[]) => ChildProcess;
}

export interface KernelInfo {
  /** True when this call started a kernel process. A process that attached to another kernel also counts. */
  readonly started: boolean;
  readonly socketPath: string;
  readonly serverVersion: string;
  readonly protocolMajor: number;
  readonly protocolMinor: number;
  readonly instanceId: string;
}

export const DEFAULT_IDLE_EXIT_SECONDS = 1_800;
/** macOS looks at a new program before its first start, and that takes long on a busy computer. */
const DEFAULT_START_DEADLINE_MS = 60_000;
const ENDED_DEADLINE_MS = 10_000;
const PROBE_DEADLINE_MS = 1_000;
const POLL_MS = 50;
/** More than a refusal of the kernel has. The refusal is the last thing that it says. */
const LONGEST_WORDS = 4_096;
const LONGEST_REASON = 500;
/** What a kernel says that was too late (`crates/harness-kernel/src/cli.rs`): the one with the lock may only be slow, for example with a large ledger. */
const OTHER_HAS_THE_LOCK = /^another instance holds the lock/;

/** One start per app home at a time in this process; keyed by the resolved path. */
const flights = new Map<string, Promise<KernelInfo>>();

export function ensureKernel(options: EnsureOptions): Promise<KernelInfo> {
  const key = resolve(options.appHome);
  const running = flights.get(key);
  if (running !== undefined) {
    return running.then((info) => ({ ...info, started: false }));
  }
  const flight = bringUp(options).finally(() => {
    flights.delete(key);
  });
  flights.set(key, flight);
  return flight;
}

async function bringUp(options: EnsureOptions): Promise<KernelInfo> {
  const appHome = resolve(options.appHome);
  assertSocketPath(join(appHome, "run", "kernel.sock"));
  const found = await probe(appHome);
  if (found !== null) return { ...found, started: false };

  const binary = options.binary ?? process.env.HARNESS_KERNEL_BIN;
  if (binary === undefined || binary === "") {
    throw new KernelError({
      code: "ERR_KERNEL_BINARY",
      message: "no kernel binary is named: set HARNESS_KERNEL_BIN or pass binary",
      outcome: "not_sent",
    });
  }
  if (!existsSync(binary)) {
    throw new KernelError({
      code: "ERR_KERNEL_BINARY",
      message: "the kernel binary named by HARNESS_KERNEL_BIN or binary does not exist",
      outcome: "not_sent",
    });
  }
  const words = options.spawn === undefined ? openWords() : null;
  try {
    return await started(appHome, binary, options, words);
  } finally {
    if (words !== null) closeSync(words);
  }
}

async function started(
  appHome: string,
  binary: string,
  options: EnsureOptions,
  words: number | null,
): Promise<KernelInfo> {
  const start = options.spawn ?? ((program, args) => detachedSpawn(program, args, words));
  const idleExit = options.idleExitSeconds ?? DEFAULT_IDLE_EXIT_SECONDS;
  const child = start(binary, ["--app-home", appHome, "--idle-exit", String(idleExit)]);
  const begun = Date.now();
  /** How the program has ended, when nothing of its own says it. Null while it runs. */
  const end: { how: string | null } = { how: null };
  let until = begun + (options.deadlineMs ?? DEFAULT_START_DEADLINE_MS);
  child.once("exit", (_code, signal) => {
    end.how = signal === null ? "" : `the system or somebody has ended it (${signal})`;
    until = Math.min(until, Date.now() + ENDED_DEADLINE_MS);
  });
  child.once("error", (error) => {
    end.how = `its program cannot be run: ${error.message}`;
  });

  for (;;) {
    // Before the look at the socket: another kernel can have come up while this one ended. What one says that still runs is no reason.
    const reason = end.how === null ? "" : reasonIn(words) || end.how;
    const isRefused = reason !== "" && !OTHER_HAS_THE_LOCK.test(reason);
    const up = await probe(appHome);
    if (up !== null) return { ...up, started: true };
    if (isRefused || Date.now() >= until) {
      const waitedMs = Date.now() - begun;
      throw new KernelError({
        code: "ERR_KERNEL_START",
        message:
          reason === ""
            ? `no kernel answered on its socket within ${waitedMs} ms`
            : `the kernel did not start: ${reason}`,
        outcome: "not_sent",
        details: { waited_ms: waitedMs, ...(reason === "" ? {} : { reason }) },
      });
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

/** A kernel that is starting or going away: it listens no more, or drops the connection before it answers. */
const NOT_UP = new Set(["ERR_KERNEL_NOT_RUNNING", "ERR_CONNECTION_LOST", "ERR_DEADLINE"]);

/**
 * The running kernel of an app home, or null when none answers. A kernel of another major is an error. One that is full answers at once, so it
 * runs, and whoever looks for it waits for a place as long as every other client does.
 */
async function probe(appHome: string): Promise<Omit<KernelInfo, "started"> | null> {
  for (const until = Date.now() + DEFAULT_CONNECT_DEADLINE_MS; ; ) {
    try {
      return await asked(appHome);
    } catch (error) {
      const isFull = error instanceof KernelError && error.code === "ERR_TOO_MANY_CLIENTS";
      if (!isFull || Date.now() >= until) throw error;
    }
  }
}

async function asked(appHome: string): Promise<Omit<KernelInfo, "started"> | null> {
  const socketPath = join(appHome, "run", "kernel.sock");
  let client: KernelClient | undefined;
  try {
    client = await KernelClient.connect({
      appHome,
      as: "anonymous",
      deadlineMs: PROBE_DEADLINE_MS,
    });
    const version = await client.call("kernel.version", {});
    return {
      socketPath,
      serverVersion: version.server_version,
      protocolMajor: version.protocol.major,
      protocolMinor: version.protocol.minor,
      instanceId: client.instanceId,
    };
  } catch (error) {
    if (error instanceof KernelError && NOT_UP.has(error.code)) return null;
    throw error;
  } finally {
    client?.close();
  }
}

/**
 * A file without a name, for what the started program says. It is no pipe: a kernel outlives this process, and whoever writes into a pipe
 * that nobody reads gets an error. Without a place for the file the kernel starts all the same, and only its reason is not known.
 */
function openWords(): number | null {
  try {
    const folder = mkdtempSync(join(tmpdir(), "kernel-start-"));
    try {
      return openSync(join(folder, "said"), "wx+", 0o600);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  } catch {
    // intentionally ignored: the kernel needs no such file, and a start that fails still says that nobody answered
    return null;
  }
}

/** The last thing that the program said, on one line and without its name. */
function reasonIn(words: number | null): string {
  if (words === null) return "";
  const room = Buffer.alloc(LONGEST_WORDS);
  const lines = room.toString("utf8", 0, readSync(words, room, 0, room.length, 0)).split("\n");
  const last = lines.findLast((line) => line.trim() !== "") ?? "";
  return last
    .replace(/^harness-kernel: /, "")
    .trim()
    .slice(0, LONGEST_REASON);
}

/** A start that outlives this process. Its error is heard by whoever waits for the socket, and by nobody after that. */
function detachedSpawn(binary: string, args: string[], words: number | null): ChildProcess {
  const stdio = ["ignore", "ignore", words ?? "ignore"] as const;
  const child = spawn(binary, args, { stdio: [...stdio], detached: true });
  child.on("error", () => undefined);
  child.unref();
  return child;
}
