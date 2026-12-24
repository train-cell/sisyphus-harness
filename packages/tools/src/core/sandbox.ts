/** The virtual machine in which scripts run (plan §7.4). It has nothing but the calls that it is given. */
import { setTimeout as pause } from "node:timers/promises";
import {
  type CodemodeResult,
  CodemodeSandbox,
  type CodemodeTool,
} from "@earendil-works/pi-codemode";

export type { CodemodeResult, CodemodeTool };

export interface ScriptLimits {
  /** With the time of the calls that it makes. */
  readonly timeoutMs: number;
  readonly memoryBytes: number;
}

const WORKER_END_MS = 5_000;
/** The longest time that a timer of Node can hold. */
const MOST_MS = 2 ** 31 - 1;

/** Runs the body of an async function. The answer comes when the machine has ended. It throws only when the machine itself is broken. */
export async function runInSandbox(
  script: string,
  tools: CodemodeTool[],
  limits: ScriptLimits,
  signal: AbortSignal,
): Promise<CodemodeResult> {
  const ends: Promise<void>[] = [];
  const sandbox = new CodemodeSandbox({
    tools,
    timeoutMs: Math.min(MOST_MS, limits.timeoutMs),
    memoryLimitBytes: limits.memoryBytes,
    onWorkerStarted: (exited) => ends.push(exited),
  });
  try {
    return await sandbox.execute(script, { signal });
  } finally {
    await sandbox.close();
    // The machine is told to stop. The answer waits until it has.
    await Promise.race([Promise.all(ends), pause(WORKER_END_MS, undefined, { ref: false })]);
  }
}
