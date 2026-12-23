/**
 * Runs a program that has fault points. runUntilFault proves that the program died at the named point
 * and not somewhere else. runProgram runs it without a fault, which is how a restart is tested.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TestkitError } from "../errors.ts";
import { FAULT_VARIABLE, MARKER_VARIABLE, parseFaultSpec } from "./fault-point.ts";

export interface ProgramOptions {
  command: string;
  args: readonly string[];
  /** Added to a minimal environment: PATH only, so that a run does not read the user's variables. */
  env: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
}

export interface ProgramRun {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface FaultRunOptions extends ProgramOptions {
  /** The fault: `name` or `name:N`. */
  fault: string;
  /** Where the proof file goes. A new temporary folder when none is given. */
  folder?: string;
}

export interface FaultRunResult {
  at: string;
  count: number;
  signal: "SIGKILL";
}

export function runProgram(options: ProgramOptions): Promise<ProgramRun> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", ...options.env };
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            child.kill("SIGKILL");
          }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode, signal) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

/** Runs the program with the fault set. It must die with SIGKILL, and the proof must name the point. */
export async function runUntilFault(options: FaultRunOptions): Promise<FaultRunResult> {
  const wanted = parseFaultSpec(options.fault);
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), "fault-proof-"));
  const marker = join(folder, `${wanted.name}-${wanted.occurrence}.jsonl`);
  const run = await runProgram({
    ...options,
    env: { ...options.env, [FAULT_VARIABLE]: options.fault, [MARKER_VARIABLE]: marker },
  });
  if (run.signal !== "SIGKILL") {
    if (run.exitCode === 0) {
      throw new TestkitError(
        "ERR_FAULT_NOT_REACHED",
        `the program finished without reaching ${options.fault}`,
      );
    }
    throw new TestkitError(
      "ERR_FAULT_OTHER_EXIT",
      `the program stopped another way (exit ${run.exitCode}, signal ${run.signal})`,
    );
  }
  const lines = existsSync(marker)
    ? readFileSync(marker, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
    : [];
  const proof = lines
    .map((line) => JSON.parse(line) as { fault: string; count: number })
    .find((item) => item.fault === wanted.name);
  if (proof === undefined) {
    throw new TestkitError(
      "ERR_FAULT_UNPROVEN",
      `the program was killed, but no proof names ${wanted.name}`,
    );
  }
  return { at: proof.fault, count: proof.count, signal: "SIGKILL" };
}
