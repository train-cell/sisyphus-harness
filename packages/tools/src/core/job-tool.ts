/**
 * `job` (plan §7.6): the background jobs of this session, listed, read and stopped. A job is started by `bash` with `background`
 * set to true. It is on the shelf, like `run_status`, so the direct tools stay the same.
 */

import { ToolError } from "../errors.ts";
import type { KernelAccess } from "../kernel/access.ts";
import type { Outcome, Tool } from "../tool.ts";
import { CORE, JOB } from "./names.ts";

const ACTIONS = ["list", "read", "stop"] as const;
/** The most output that one read gives back. */
const MOST_READ = 64 * 1024;
const DEFAULT_READ = 16 * 1024;

export function jobTool(kernel: KernelAccess): Tool {
  return {
    name: JOB,
    source: CORE,
    toolClass: "shell",
    changes: false,
    description:
      "Lists the background jobs of this session, reads a part of the output of one (from offset, at most limit bytes), or stops one. Start a job with bash and background set to true.",
    parameters: {
      type: "object",
      properties: {
        action: { enum: [...ACTIONS] },
        job_id: { type: "string", minLength: 1 },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: MOST_READ },
      },
      required: ["action"],
      additionalProperties: false,
    },
    asks: async () => [{ permission: "ledger_read", tool_class: "session" }],
    prepare: async (values) => {
      const action = String(values.action);
      const jobId = typeof values.job_id === "string" ? values.job_id : null;
      if (action !== "list" && jobId === null) {
        throw new ToolError(
          "ERR_ARGUMENT_MISSING",
          `${action} needs the job_id of the job`,
          "none",
        );
      }
      return {
        summary: jobId === null ? `job ${action}` : `job ${action} ${jobId}`,
        effects: [],
        async run(): Promise<Outcome> {
          if (action === "list") {
            const jobs = await kernel.jobs();
            const lines = jobs.map(
              (job) =>
                `${job.job_id} ${job.state} ${job.title}${job.end === null ? "" : ` (${job.end.end})`}`,
            );
            const value = jobs.map((job) => ({
              job_id: job.job_id,
              state: job.state,
              title: job.title,
              end: job.end?.end ?? null,
            }));
            return {
              ok: true,
              text: lines.length === 0 ? "no jobs in this session" : lines.join("\n"),
              value,
            };
          }
          if (action === "read") {
            const offset = typeof values.offset === "number" ? values.offset : 0;
            const limit = typeof values.limit === "number" ? values.limit : DEFAULT_READ;
            const output = await kernel.jobRead(String(jobId), offset, limit);
            const data = Buffer.from(output.data_hex, "hex").toString("utf8");
            const head = `[job ${output.job.job_id} ${output.job.state}, bytes ${output.offset}-${output.offset + Buffer.byteLength(data)} of ${output.total}]`;
            const value = {
              job_id: output.job.job_id,
              state: output.job.state,
              offset: output.offset,
              total: output.total,
              data,
            };
            return { ok: true, text: `${head}\n${data}`, value };
          }
          const stopped = await kernel.jobStop(String(jobId));
          return {
            ok: true,
            text: stopped ? `job ${jobId} is being stopped` : `job ${jobId} has ended already`,
          };
        },
      };
    },
  };
}
