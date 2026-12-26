/** The end of a job, as the kernel puts it in line for the session, and as the model reads it. */
import { stripVTControlCharacters } from "node:util";
import type { JsonValue } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";

export interface JobEnd {
  readonly jobId: string;
  readonly runId: string;
  /** The command as one line, without stored secrets. */
  readonly title: string;
  readonly end: "exited" | "signal" | "deadline" | "output_limit" | "stopped" | "lost";
  readonly code: number | null;
  readonly durationMs: number | null;
  readonly logBytes: number;
  /** The last lines of its output. */
  readonly tail: string;
}

const ENDS: readonly JobEnd["end"][] = [
  "exited",
  "signal",
  "deadline",
  "output_limit",
  "stopped",
  "lost",
];

/** `redact` takes the credentials out that the kernel does not know. */
export function readJobEnd(payload: JsonValue, redact = (text: string): string => text): JobEnd {
  const at = payload as { readonly [member: string]: JsonValue };
  const number = (value: JsonValue | undefined) => (typeof value === "number" ? value : null);
  const end = ENDS.find((known) => known === at.end);
  const { job_id, run_id, title, tail } = at;
  const texts = [job_id, run_id, title, tail];
  if (end === undefined || !texts.every((text) => typeof text === "string")) {
    throw new RuntimeError("ERR_MESSAGE_DAMAGED", "the end of a job cannot be read");
  }
  return {
    jobId: String(job_id),
    runId: String(run_id),
    title: redact(String(title)),
    end,
    code: number(at.code),
    durationMs: number(at.duration_ms),
    logBytes: number(at.log_bytes) ?? 0,
    tail: redact(readable(String(tail))),
  };
}

/** Without colors and orders to a terminal, and of a line that was written over again and again only what stood there at the end. */
function readable(text: string): string {
  const lines = stripVTControlCharacters(text).split(/\r*\n/);
  return lines
    .map((line) => line.replace(/\r+$/, ""))
    .map((line) => line.slice(line.lastIndexOf("\r") + 1).replace(CONTROL, ""))
    .join("\n");
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: these signs are what is taken out
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

function howItEnded({ end, code, durationMs }: JobEnd): string {
  const after = durationMs === null ? "" : ` after ${Math.round(durationMs / 100) / 10} s`;
  switch (end) {
    case "exited":
      return `ended with exit code ${code}${after}`;
    case "signal":
      return `was ended by signal ${code}${after}`;
    case "deadline":
      return `was stopped at its time limit${after}`;
    case "output_limit":
      return `was stopped because it wrote too much${after}`;
    case "stopped":
      return `was stopped${after}`;
    case "lost":
      return "was ended together with the kernel. Nobody knows how far it came, so look at what it was to do";
  }
}

/**
 * The end of a job as an event of the run (phase `job`): what a person sees of it on the terminal. Its output is already redacted, by the
 * kernel and by whoever has read it, so only the last line with words is kept, and at most 200 letters of it. The event stands for ever.
 */
export function jobEventOf(job: JobEnd): Readonly<Record<string, JsonValue>> {
  const line = lastLineOf(job.tail);
  const exact = job.code !== null && Number.isInteger(job.code) && job.code >= 0 && job.code <= 255;
  return {
    phase: "job",
    job_id: job.jobId,
    end: job.end,
    ...(exact ? { exit_code: job.code as number } : {}),
    ...(line === "" ? {} : { last_line: line }),
  };
}

export function lastLineOf(tail: string): string {
  const line = tail
    .split("\n")
    .map((text) => text.trim())
    .findLast((text) => text !== "");
  return [...(line ?? "")].slice(0, 200).join("");
}

/** What the job printed is data of a stranger, so it stands in a frame that it cannot close. */
export function jobReport(job: JobEnd): string {
  const lead = `The background job ${job.jobId} ${howItEnded(job)}. Command: ${job.title}`;
  if (job.tail === "") return `<job>\n${plain(lead)}\nIt printed nothing.\n</job>`;
  const all = `Its output has ${job.logBytes} bytes. The last lines:`;
  return `<job>\n${plain(lead)}\n${all}\n${plain(job.tail)}\n</job>`;
}

const plain = (text: string) => text.replace(/</g, "\\u003c");
