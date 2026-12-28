/**
 * A command that runs as a job of the kernel although somebody waits for it: what it prints can be read while it works, and it can go on when
 * the wait is over. A job has one pipe for what a command prints and for its errors, so both stand together in the order in which they came.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { JobOutput, JobRecord, KernelAccess } from "../kernel/access.ts";
import { wholePiece } from "../text.ts";

export interface Waiting {
  /** Stops the command. Its end is waited for all the same. */
  readonly signal: AbortSignal;
  /** Hears what the command prints, piece by piece, without stored secrets. */
  readonly says?: ((text: string) => void) | undefined;
  /** So long somebody waits. Absent: to the end of the command. */
  readonly patienceMs?: number | undefined;
}

const READ_BYTES = 1 << 16;
/** The kernel is asked soon after something was printed, and less often while nothing is. */
const FIRST_MS = 40;
const MOST_MS = 400;

/** The job and the length of its output when the wait is over: its state says whether it has ended. */
export async function awaited(
  kernel: Pick<KernelAccess, "jobRead" | "jobStop">,
  jobId: string,
  { signal, says, patienceMs = Number.POSITIVE_INFINITY }: Waiting,
): Promise<{ readonly job: JobRecord; readonly total: number }> {
  const until = performance.now() + patienceMs;
  let offset = 0;
  for (let pause = FIRST_MS; ; ) {
    if (signal.aborted) await kernel.jobStop(jobId);
    const output = await kernel.jobRead(jobId, offset, says === undefined ? 1 : READ_BYTES);
    const { job, total } = output;
    const isOver = job.state !== "running";
    const before = offset;
    if (says !== undefined) offset = tell(output, says);
    if (isOver && (says === undefined || offset >= total)) return { job, total };
    if (offset > before && offset < total) continue;
    // Whoever stopped it hears how it ended, also when that takes a moment.
    if (!isOver && !signal.aborted && performance.now() >= until) return { job, total };
    pause = offset > before ? FIRST_MS : Math.min(MOST_MS, pause * 2);
    const left = signal.aborted ? pause : Math.min(pause, until - performance.now());
    await untilStopped(Math.max(1, left), signal);
  }
}

function tell({ job, data_hex, offset }: JobOutput, says: (text: string) => void): number {
  const bytes = Buffer.from(data_hex, "hex");
  const { text, to } = wholePiece(bytes, READ_BYTES, job.state === "running");
  if (text !== "") says(text);
  return offset + to;
}

/** A stop ends the pause at once. After it the pauses are whole ones, or the kernel would be asked without a rest. */
async function untilStopped(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return sleep(ms);
  // intentionally ignored: the only thing that ends it early is the signal
  await sleep(ms, undefined, { signal }).catch(() => undefined);
}
