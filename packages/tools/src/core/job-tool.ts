/**
 * `job` (plan §7.6): the background jobs of this session, listed, read and stopped. A job is started by `bash` with `background`
 * set to true. It is on the shelf, like `run_status`, so the direct tools stay the same.
 */

import { ToolError } from "../errors.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { visible, wholePiece } from "../text.ts";
import type { Outcome, Tool } from "../tool.ts";
import { CORE, JOB } from "./names.ts";

const ACTIONS = ["list", "read", "stop", "watch"] as const;
/** A letter has at most four bytes, so a read can always give one whole letter. */
const LEAST_READ = 4;
const MOST_WATCH_CHARS = 500;

/**
 * What a run does with a job that the model watches: it keeps the words, and the lines of the job that have them reach the model between
 * two of its calls. It is the run that has the messages, so a run without one cannot watch a job.
 */
export interface JobWatching {
  watch(
    jobId: string,
    words: readonly string[],
  ): Promise<{ readonly ok: boolean; readonly text: string }>;
}

/** The words of a watch: separated by commas, trimmed, the empty ones left out. */
const wordsOf = (given: unknown): string[] =>
  typeof given === "string"
    ? given
        .split(",")
        .map((word) => word.trim())
        .filter((word) => word !== "")
    : [];

/** `outputBytes` is what one result of a tool may carry, as bash has it: a read gives no more than that. */
export function jobTool(kernel: KernelAccess, outputBytes: number, watching?: JobWatching): Tool {
  return {
    name: JOB,
    source: CORE,
    toolClass: "shell",
    changes: false,
    description: `Lists the background jobs of this session, reads a part of the output of one (from offset, at most limit bytes and at most ${outputBytes}; the reply says where the next read begins), stops one, or watches one for words: watch takes the words separated by commas, and from then on the new lines of the job that have one of them reach you between your calls. Start a job with bash and background set to true.`,
    parameters: {
      type: "object",
      properties: {
        action: { enum: [...ACTIONS] },
        job_id: { type: "string", minLength: 1 },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: LEAST_READ, maximum: outputBytes },
        watch: { type: "string", maxLength: MOST_WATCH_CHARS },
      },
      required: ["action"],
      additionalProperties: false,
    },
    asks: async () => [{ permission: "ledger_read", tool_class: "session" }],
    prepare: async (values) => {
      const action = String(values.action);
      const jobId = typeof values.job_id === "string" ? values.job_id : null;
      if (action !== "list" && jobId === null) {
        throw new ToolError("ERR_TOOL_ARGUMENTS", `${action} needs the job_id of the job`, "none");
      }
      const words = action === "watch" ? wordsOf(values.watch) : [];
      if (action === "watch" && words.length === 0) {
        throw new ToolError(
          "ERR_TOOL_ARGUMENTS",
          "a watch needs at least one word, separated by commas",
          "none",
        );
      }
      const limit = typeof values.limit === "number" ? values.limit : outputBytes;
      if (action === "read" && limit > outputBytes) {
        throw new ToolError(
          "ERR_TOOL_ARGUMENTS",
          `a read gives at most ${outputBytes} bytes`,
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
                `${job.job_id} ${job.state} ${visible(job.title)}${job.end === null ? "" : ` (${job.end.end})`}`,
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
            const output = await kernel.jobRead(String(jobId), offset, limit);
            const piece = wholePiece(
              Buffer.from(output.data_hex, "hex"),
              limit,
              output.job.state === "running",
            );
            const from = output.offset + piece.from;
            const next = output.offset + piece.to;
            const head = `[job ${output.job.job_id} ${output.job.state}, bytes ${from}-${next} of ${output.total}]`;
            const value = {
              job_id: output.job.job_id,
              state: output.job.state,
              offset: from,
              next_offset: next,
              total: output.total,
              data: piece.text,
            };
            return { ok: true, text: `${head}\n${visible(piece.text)}`, value };
          }
          if (action === "watch") {
            if (watching === undefined) {
              return {
                ok: false,
                text: `job ${jobId} cannot be watched in this run: the run does not read its messages`,
              };
            }
            return watching.watch(String(jobId), words);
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
