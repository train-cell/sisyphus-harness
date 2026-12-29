/** `daemon worker`: the program that the scheduler starts for one execution of a job. */
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { hasPerson, wholeOf } from "../io.ts";
import { workIn, workOnJob } from "../work/job-worker.ts";

const WORK_BYTES = 8 * 1024 * 1024;

export const daemonWorker: Command = {
  name: "daemon worker",
  places: [],
  options: {},
  isHidden: true,
  summary: "works on one execution of a job that the calendar has started",
  help: "The work comes as one line through standard input. Only the lasting program starts it.",
  async run(invocation) {
    const { io } = invocation;
    if (hasPerson(io))
      throw new UsageError("this is no command for people. Ask for a run of a job with: cron run");
    const bytes = await wholeOf(io.stdin, WORK_BYTES);
    if (bytes === null) throw new UsageError("this is no work of a job");
    return workOnJob(invocation, workIn(bytes.toString("utf8")));
  },
};
