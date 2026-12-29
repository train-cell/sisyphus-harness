/**
 * The jobs in the lasting program (plan §13, H9): the scheduler on a connection of its own, and the worker program of each execution. The
 * worktrees of the jobs lie beside the home and not in it, because the kernel lets no run work where the tokens and the settings are.
 */
import {
  KernelLink,
  type Notice,
  ProcessWorker,
  reasonsToWait,
  Scheduler,
  type SchedulerOptions,
  SystemClock,
  Worktrees,
} from "@harness/cron";
import { isCommandRun } from "@harness/runtime";
import { waitsForMemory } from "../team/in-memory.ts";
import { saidByCommand } from "../work/job-command.ts";
import { lastWords } from "../work/last-words.ts";
import { PROGRAM } from "./spawn.ts";

export interface Jobs {
  /** One look at the jobs that begins now, for a program that has just woken up. */
  look(): Promise<void>;
  /** Begins nothing more. A worker goes on by itself, and the next lasting program writes its end down. */
  stop(): Promise<void>;
}

/** Where the jobs that change files have their copies of a project. */
export const jobFolders = (appHome: string): string => `${appHome}-jobs`;

/** One line of the log of the program. A name is a word of a person, so it is written as JSON: no line of it looks like another one. */
function lineOf(notice: Notice): string | null {
  const at = new Date().toISOString();
  if (notice.kind === "problem")
    return JSON.stringify({
      at,
      what: "job_problem",
      job_id: notice.job?.job_id,
      code: notice.code,
    });
  if (notice.kind === "ended")
    return JSON.stringify({
      ...{ at, what: "job_ended", job_id: notice.job.job_id },
      ...{ exec_id: notice.execution.exec_id, status: notice.execution.status },
    });
  if (notice.kind === "started" || notice.kind === "taken_over")
    return JSON.stringify({
      ...{ at, what: `job_${notice.kind}`, job_id: notice.job.job_id },
      exec_id: notice.execution.exec_id,
    });
  // Said once for each moment, and again when it waits for another thing.
  if (notice.kind === "held")
    return JSON.stringify({
      ...{ at, what: "job_waits", job_id: notice.job.job_id, waits_for: notice.waitsFor },
    });
  return null;
}

export function startJobs(
  appHome: string,
  env: NodeJS.ProcessEnv,
  say: (line: string) => void,
  gates: Pick<SchedulerOptions, "before" | "isToldElsewhere"> = {},
): Jobs {
  const link = KernelLink.at(appHome);
  const { HARNESS_KERNEL_BIN: kernel } = env;
  const scheduler = new Scheduler({
    ...gates,
    call: link.call,
    clock: new SystemClock(),
    worker: new ProcessWorker({
      command: [process.execPath, PROGRAM, "daemon", "worker", "--json"],
      env: {
        APP_HOME: appHome,
        // A checkout and a test have their kernel at another place than an installed program.
        ...(kernel === undefined || kernel === "" ? {} : { HARNESS_KERNEL_BIN: kernel }),
      },
    }),
    worktrees: new Worktrees(jobFolders(appHome)),
    room: () => reasonsToWait(link.call),
    roomOfModel: (profile) => waitsForMemory(appHome, profile),
    answerOf: (run) =>
      isCommandRun(run.contract) ? saidByCommand(link, run) : lastWords(link, run),
    onNotice: (notice) => {
      const line = lineOf(notice);
      if (line !== null) say(line);
    },
  });
  scheduler.start();
  return {
    async look() {
      await scheduler.lookNow();
    },
    async stop() {
      await scheduler.stop();
      await link.close();
    },
  };
}
