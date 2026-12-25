/**
 * ensureKernel (decision 0002, "$APP_HOME" and "Start, stop and the lock"). It finds the kernel that runs for an app
 * home, or starts the binary and waits for its socket. Callers in this process that ask at the same time share one
 * start. Callers in other processes are held back by the kernel's own lock: a second start attaches to the running
 * kernel and exits. Nothing here deletes a socket or a lock: a leftover socket is the kernel's to remove.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { KernelClient } from "./client.ts";
import { KernelError } from "./errors.ts";
import { assertSocketPath } from "./wire.ts";

export interface EnsureOptions {
  readonly appHome: string;
  /** The kernel binary. Defaults to the value of HARNESS_KERNEL_BIN. */
  readonly binary?: string;
  /**
   * How long to wait for the socket after a start. Default one minute, or ten seconds after the started program has
   * ended: it could not start, or another kernel holds the lock and comes up in these seconds.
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
  const start = options.spawn ?? detachedSpawn;
  const idleExit = options.idleExitSeconds ?? DEFAULT_IDLE_EXIT_SECONDS;
  const child = start(binary, ["--app-home", appHome, "--idle-exit", String(idleExit)]);
  const begun = Date.now();
  let until = begun + (options.deadlineMs ?? DEFAULT_START_DEADLINE_MS);
  const ended = () => {
    until = Math.min(until, Date.now() + ENDED_DEADLINE_MS);
  };
  child.once("exit", ended);
  child.once("error", ended);

  for (;;) {
    const up = await probe(appHome);
    if (up !== null) return { ...up, started: true };
    if (Date.now() >= until) {
      const waitedMs = Date.now() - begun;
      throw new KernelError({
        code: "ERR_KERNEL_START",
        message: `no kernel answered on its socket within ${waitedMs} ms`,
        outcome: "not_sent",
        details: { waited_ms: waitedMs },
      });
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

/** A kernel that is starting or going away: it listens no more, or drops the connection before it answers. */
const NOT_UP = new Set(["ERR_KERNEL_NOT_RUNNING", "ERR_CONNECTION_LOST", "ERR_DEADLINE"]);

/** The running kernel of an app home, or null when none answers. A kernel of another major is an error. */
async function probe(appHome: string): Promise<Omit<KernelInfo, "started"> | null> {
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

/** A start that outlives this process. A failed start shows as a socket that never answers, so its error is ignored. */
function detachedSpawn(binary: string, args: string[]): ChildProcess {
  const child = spawn(binary, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
  return child;
}
