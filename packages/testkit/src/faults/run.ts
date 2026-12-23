/**
 * Runs a program that has fault points. runUntilFault proves that the program died at the named point,
 * at the wanted time, in this run, and not somewhere else. runProgram runs it without a fault, which is
 * how a restart is tested.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeEgressGuard, egressChildEnv } from "../egress/guard.ts";
import { TestkitError } from "../errors.ts";
import { FAULT_VARIABLE, MARKER_VARIABLE, parseFaultSpec } from "./fault-point.ts";

export interface ProgramOptions {
  command: string;
  args: readonly string[];
  /**
   * Added to a minimal environment: PATH, and the egress guard when one is on here. So a run does not
   * read the user's variables.
   */
  env: Record<string, string>;
  cwd?: string;
  /** After this time the program and everything that it started are killed. 60 seconds when not set. */
  timeoutMs?: number;
}

export interface ProgramRun {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** True when the time limit ended it. The signal alone cannot tell this from another kill. */
  timedOut: boolean;
  pid: number;
  stdout: string;
  stderr: string;
}

export interface FaultRunOptions extends ProgramOptions {
  /** The fault: `name` or `name:N`. */
  fault: string;
  /** Where the proof goes, in a new folder for each run. The temporary folder when none is given. */
  folder?: string;
}

export interface FaultRunResult {
  at: string;
  count: number;
  signal: "SIGKILL";
}

const TIMEOUT_MS = 60_000;
/** How long the last output may take after the program ended. Another process may hold the pipes open. */
const DRAIN_MS = 250;

/** Kills the program and all programs that it started. They are one process group. */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    // ESRCH: the group has ended by itself in the meantime.
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export function runProgram(options: ProgramOptions): Promise<ProgramRun> {
  const guard = activeEgressGuard() === undefined ? {} : egressChildEnv({}, options.env);
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", ...options.env, ...guard };
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // An own process group, so that the time limit reaches the children of the program too.
      detached: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    let drain: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killGroup(child.pid);
    }, options.timeoutMs ?? TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(
        new TestkitError(
          "ERR_PROGRAM_START",
          `${options.command} did not start: ${(error as NodeJS.ErrnoException).code ?? error.message}`,
        ),
      );
    });
    const { pid } = child;
    if (pid === undefined) return;
    // "close" waits for every process that holds the pipes, also for one that the program left behind.
    child.once("exit", () => {
      clearTimeout(timer);
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, DRAIN_MS);
    });
    child.once("close", (exitCode, signal) => {
      clearTimeout(drain);
      resolve({
        exitCode,
        signal,
        timedOut,
        pid,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

interface Proof {
  fault: string;
  count: number;
  pid: number;
}

/** The one line that the dying process wrote, or null when it is missing or cannot be read. */
function readProof(marker: string): Proof | null {
  if (!existsSync(marker)) return null;
  try {
    return JSON.parse(readFileSync(marker, "utf8")) as Proof;
  } catch {
    // intentionally ignored: more than one line, or half a line, is no proof, and the caller says so.
    return null;
  }
}

/**
 * Runs the program with the fault set. It must die with SIGKILL, and the proof must name the point, the
 * time and the process. The program must be the one that dies: a shell around it has another pid.
 */
export async function runUntilFault(options: FaultRunOptions): Promise<FaultRunResult> {
  const wanted = parseFaultSpec(options.fault);
  // A new folder for each run: the proof of an earlier run must not count for this one.
  const folder = mkdtempSync(join(options.folder ?? tmpdir(), "fault-proof-"));
  const marker = join(folder, "proof.jsonl");
  try {
    const run = await runProgram({
      ...options,
      env: { ...options.env, [FAULT_VARIABLE]: options.fault, [MARKER_VARIABLE]: marker },
    });
    if (run.timedOut)
      throw new TestkitError(
        "ERR_FAULT_TIMEOUT",
        `the program was still running at its time limit and did not reach ${options.fault}`,
      );
    if (run.signal !== "SIGKILL") {
      if (run.exitCode === 0)
        throw new TestkitError(
          "ERR_FAULT_NOT_REACHED",
          `the program finished without reaching ${options.fault}`,
        );
      throw new TestkitError(
        "ERR_FAULT_OTHER_EXIT",
        `the program stopped another way (exit ${run.exitCode}, signal ${run.signal})`,
      );
    }
    const proof = readProof(marker);
    if (proof?.fault !== wanted.name || proof.count !== wanted.occurrence || proof.pid !== run.pid)
      throw new TestkitError(
        "ERR_FAULT_UNPROVEN",
        `the program was killed, but nothing proves that it was at ${options.fault}`,
      );
    return { at: proof.fault, count: proof.count, signal: "SIGKILL" };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
