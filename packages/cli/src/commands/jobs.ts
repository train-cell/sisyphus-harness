/**
 * `jobs`, `jobs read JOB` and `jobs stop JOB`: the background jobs of the sessions, what a job has printed, and a stop of one (plan
 * H12, §7.6). The end of a job comes to its session once, in the conversation; this lists it at any time.
 */
import { visible, wholePiece } from "@harness/tools";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";

/** The most jobs that one list shows. */
const LISTED = 50;
/** What one read gives back when nobody says how much. */
const DEFAULT_BYTES = 16 * 1024;
const MOST_BYTES = 1 << 20;
/** A letter has at most four bytes, so one read can always give a whole letter. */
const LEAST_BYTES = 4;

export const jobs: Command = {
  name: "jobs",
  places: [],
  options: { session: { type: "string" } },
  summary: "the background jobs, and whether they have ended",
  help: `  --session ID    only the jobs of this session
Lists the jobs, newest first: their ID, state, and the command. Read one with: jobs read JOB.`,
  async run({ given, output, kernel }: Invocation): Promise<ExitCode> {
    const session = textOf(given, "session");
    const owner = await kernel.owner();
    const found = await owner.call("jobs.list", {
      ...(session === undefined ? {} : { session_id: session }),
      limit: LISTED,
    });
    output.result(found, () => (found.length === 0 ? "no jobs" : found.map(line).join("\n")));
    return EXIT.success;
  },
};

export const jobsRead: Command = {
  name: "jobs read",
  places: ["JOB"],
  options: {
    offset: { type: "string" },
    bytes: { type: "string" },
  },
  summary: "what a job has printed so far",
  help: `JOB is the ID of a job, from: jobs.
  --offset N      the first byte to show (0)
  --bytes N       how many bytes to show, from ${LEAST_BYTES} to ${MOST_BYTES} (${DEFAULT_BYTES})`,
  async run({ given, output, kernel }: Invocation): Promise<ExitCode> {
    const job_id = jobIdOf(given.places, "read");
    const offset = numberOf(given, "offset") ?? 0;
    const limit = numberOf(given, "bytes") ?? DEFAULT_BYTES;
    if (!Number.isInteger(offset) || offset < 0)
      throw new UsageError("--offset is a number, 0 or more");
    if (!Number.isInteger(limit) || limit < LEAST_BYTES || limit > MOST_BYTES) {
      throw new UsageError(`--bytes is a number from ${LEAST_BYTES} to ${MOST_BYTES}`);
    }
    const owner = await kernel.owner();
    const read = await owner.call("jobs.read", { job_id, offset, limit });
    // Whole letters at both ends: the text says where it begins and where the next read begins, so that nothing is read twice.
    const piece = wholePiece(
      Buffer.from(read.data_hex, "hex"),
      limit,
      read.job.state === "running",
    );
    const from = read.offset + piece.from;
    const next = read.offset + piece.to;
    const value = {
      job: read.job,
      offset: from,
      next_offset: next,
      total: read.total,
      text: piece.text,
    };
    output.result(value, () => visible(piece.text));
    if (next < read.total) {
      output.note(`the next read begins at byte ${next}: jobs read ${job_id} --offset ${next}`);
    }
    return EXIT.success;
  },
};

export const jobsStop: Command = {
  name: "jobs stop",
  places: ["JOB"],
  options: {},
  summary: "end a running job",
  help: "JOB is the ID of a job, from: jobs. A job that has ended is left as it is.",
  async run({ given, output, kernel }: Invocation): Promise<ExitCode> {
    const job_id = jobIdOf(given.places, "stop");
    const owner = await kernel.owner();
    const stopped = await owner.call("jobs.stop", { job_id });
    output.result(stopped, () =>
      stopped.stopped ? `✓ ${job_id} is being stopped` : `${job_id} has ended already`,
    );
    return EXIT.success;
  },
};

function jobIdOf(places: readonly string[], action: string): string {
  const [job_id] = places;
  if (job_id === undefined || job_id === "") {
    throw new UsageError(`jobs ${action} needs the ID of a job: jobs`);
  }
  return job_id;
}

interface Listed {
  readonly job_id: string;
  readonly state: string;
  readonly title: string;
  readonly end: { readonly end: string; readonly code: number | null } | null;
}

/** One job: its ID, its state, and how it ended when it has. */
function line({ job_id, state, title, end }: Listed): string {
  const how = end === null ? "" : ` (${end.end}${end.code === null ? "" : ` ${end.code}`})`;
  return `${job_id}  ${state}${how}  ${visible(title)}`;
}
