/**
 * The direct tool `bash` (plan §7.2): one command in the sandbox of the kernel. How it ended and how long it took is always
 * the first line. The whole output is in the store, and the model gets its beginning and its end.
 */
import type { Values, WorkFacts } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import {
  type CommandAsk,
  type CommandEnd,
  type JobRecord,
  type KernelAccess,
  wholeBlob,
} from "../kernel/access.ts";
import { lostNetwork } from "../run/network.ts";
import { readable } from "../run/printed.ts";
import { firstBytes, lastBytes, wholePiece } from "../text.ts";
import type { ActionRequest, Outcome, Tool } from "../tool.ts";
import { awaited, type Waiting } from "./awaited.ts";
import { BASH, CORE } from "./names.ts";

/** The time of a command in the foreground: the default and the most. */
const DEFAULT_SECONDS = 120;
const MAX_SECONDS = 600;
/**
 * The time of a job (`background` true): the default, and the most, which is the longest job of the kernel (a day). The deadline of the
 * run ends a job sooner, when the run has one that is nearer.
 */
const BACKGROUND_SECONDS = 30 * 60;
const BACKGROUND_MOST_SECONDS = 24 * 60 * 60;
/**
 * Makes a short text of a stored output, with the handle of all of it, within so many bytes. Null: there is none, and the middle
 * is cut out here.
 */
export type ShortenOutput = (
  stored: Pick<CommandEnd["stdout"], "sha256" | "bytes">,
  room: number,
) => Promise<string | null>;

/**
 * How a command in the foreground runs. `to its end`: as a job, so that whoever has asked for it sees what it prints while it works. `may go
 * on`: as a job too, and one that takes longer than the call waits goes on in the background. Absent: as a command of its own, whose
 * output is there at its end.
 */
export type AsJob = "to its end" | "may go on";

/** Beside the time of the command: the start of the sandbox, its end, and the wait for a command before it. */
const AROUND_MS = 90_000;
/** What a script gets of each stream. */
const SCRIPT_BYTES = 1 << 20;
const FRAME_BYTES = 600;
const HEAD_SHARE = 0.4;

export function bashTool(
  kernel: KernelAccess,
  outputBytes: number,
  shorten?: ShortenOutput,
  asJob?: AsJob,
): Tool {
  const mostSeconds = asJob === "to its end" ? BACKGROUND_MOST_SECONDS : MAX_SECONDS;
  const ends =
    asJob === "may go on"
      ? `The call waits ${DEFAULT_SECONDS} seconds unless seconds says more (${MAX_SECONDS} at most); a command that takes longer goes on as a job. What it prints and its errors stand together, in their order.`
      : `Ends after ${DEFAULT_SECONDS} seconds unless seconds says more (${MAX_SECONDS} at most).`;
  return {
    name: BASH,
    source: CORE,
    toolClass: "shell",
    changes: true,
    description: `Runs a shell command in a sandbox: no network, no home folder, writing only where this run may. For search use rg, for a list ls. ${ends} With background set to true it starts a job that goes on after this turn and ends with its run (${BACKGROUND_SECONDS / 60} minutes unless seconds says more, ${BACKGROUND_MOST_SECONDS} at most); the job tool lists, reads and stops it.`,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", minLength: 1 },
        folder: { type: "string", minLength: 1 },
        seconds: { type: "integer", minimum: 1, maximum: BACKGROUND_MOST_SECONDS },
        background: { type: "boolean" },
      },
      required: ["command"],
      additionalProperties: false,
    },
    limits: { timeoutMs: mostSeconds * 1_000 + AROUND_MS, maxOutputBytes: 4 * SCRIPT_BYTES },
    asks: async (values) => [requestOf(values)],
    async prepare(values, { reader }) {
      const background = values.background === true;
      // A script wants what a command prints and its errors apart, and a job has both in one.
      const awaitedAs = background || reader === "script" ? undefined : asJob;
      const usual = background || awaitedAs === "to its end" ? BACKGROUND_SECONDS : DEFAULT_SECONDS;
      const seconds = typeof values.seconds === "number" ? values.seconds : usual;
      if (!background && seconds > mostSeconds) {
        throw new ToolError(
          "ERR_TOOL_ARGUMENTS",
          `without background, seconds is at most ${mostSeconds}`,
          "none",
        );
      }
      const wallMs =
        (awaitedAs === "may go on" ? Math.max(seconds, BACKGROUND_SECONDS) : seconds) * 1_000;
      return {
        summary: `${background ? "bash in the background" : "bash"}: ${String(values.command)}`,
        // The kernel writes down the effect of a command itself, together with the approval that it uses.
        effects: [],
        wallMs,
        ...(background || awaitedAs !== undefined ? { background: true } : {}),
        ...(awaitedAs === undefined ? {} : { isAwaited: true }),
        named: (signal) => kernel.named(requestOf(values), signal),
        async run({ signal, approvalId, says }): Promise<Outcome> {
          const ask: CommandAsk = {
            request: requestOf(values),
            wallMs,
            ...(approvalId === undefined ? {} : { approvalId }),
          };
          if (background) {
            const job = await kernel.job(ask, signal);
            return { ok: true, effect: "done", text: started(job.job_id) };
          }
          if (awaitedAs !== undefined) {
            const patienceMs = awaitedAs === "may go on" ? seconds * 1_000 : undefined;
            const waiting = { signal, says, patienceMs };
            const through = await throughJob(kernel, ask, waiting, outputBytes, shorten);
            if (through !== null) return through;
            const inFront = { ...ask, wallMs: Math.min(seconds, MAX_SECONDS) * 1_000 };
            const ended = await kernel.command(inFront, signal);
            const shown = await shownOf(kernel, ended, outputBytes, shorten);
            if (shown.printed !== "") says?.(`${shown.printed}\n`);
            return forModel(ask.request, ended, shown);
          }
          const end = await kernel.command(ask, signal);
          return reader === "script"
            ? forScript(kernel, end)
            : forModel(ask.request, end, await shownOf(kernel, end, outputBytes, shorten));
        },
      };
    },
  };
}

/** The command goes on after this turn. Its end comes to the model once; `job` lists, reads and stops it. */
function started(jobId: string): string {
  return `[job ${jobId} started in the background. Its end comes to you once, when it has ended; the job tool lists, reads and stops it.]`;
}

/**
 * The command as a job that is waited for: to its end, or until nobody waits any more and it goes on. Null when all places for jobs are taken:
 * then nothing has happened, and the command can run as one of its own. A yes of the person is for a job, so with one it cannot.
 */
async function throughJob(
  kernel: KernelAccess,
  ask: CommandAsk,
  waiting: Waiting,
  outputBytes: number,
  shorten: ShortenOutput | undefined,
): Promise<Outcome | null> {
  const begun = await kernel.job(ask, waiting.signal).catch((error: unknown) => {
    if (ask.approvalId === undefined && isFull(error)) return null;
    throw error;
  });
  if (begun === null) return null;
  const { job_id } = begun;
  const { job, total } = await awaited(kernel, job_id, waiting);
  const room = Math.max(1_000, outputBytes - FRAME_BYTES);
  const printed = await printedBy(kernel, { job, total }, room, shorten);
  const isCut = total > room;
  if (job.state === "running") {
    const waited = Math.round((waiting.patienceMs ?? 0) / 1_000);
    const head = `[it still works after ${waited} s and goes on in the background as job ${job_id}, for ${ask.wallMs / 60_000} minutes at most. Its end comes to you once; the job tool reads, watches and stops it. So far it has printed ${total} bytes]`;
    const facts = { sandboxed: true, outputBytes: total };
    return { ok: true, effect: "done", goesOn: true, text: withPrinted(head, printed), facts };
  }
  // The answer of this call says how it has ended, and nobody has to hear it twice.
  await kernel.jobTold(job_id);
  const { end } = job;
  if (end === null) {
    const text = withPrinted("[nobody has seen how it ended]", printed);
    return { ok: false, code: "ERR_TOOL_FAILED", effect: "unknown", text };
  }
  const ended = {
    end: end.end as CommandEnd["end"],
    code: end.code,
    duration_ms: end.duration_ms,
    left_behind: 0,
  };
  const [only, second] = job.log;
  const handle = isCut && only !== undefined && second === undefined ? only.sha256 : null;
  const facts: WorkFacts = {
    sandboxed: true,
    ...(ended.end === "exited" && ended.code !== null ? { exitCode: ended.code } : {}),
    outputBytes: total,
    ...(handle === null ? {} : { handle: `evidence://${handle}` }),
  };
  return { ...answered(ask.request, ended, printed), facts };
}

/** The kernel runs only so many jobs at once, for all projects together. */
const isFull = (error: unknown): boolean =>
  error instanceof ToolError && error.code === "ERR_PAUSED" && error.effect === "none";

const withPrinted = (head: string, printed: string): string =>
  printed === "" ? head : `${head}\n${printed}`;

/** How the command ended and what it printed. When it failed and speaks of a missing network, a line below says to both that no yes gives it one. */
function answered(
  request: ActionRequest,
  end: Parameters<typeof headline>[0],
  printed: string,
): Pick<Outcome, "ok" | "code" | "effect" | "text" | "tellsPerson"> {
  const how = verdict(end);
  const lost = how.ok ? null : lostNetwork(request, printed);
  const text = withPrinted(headline(end), printed);
  if (lost === null) return { ...how, text };
  return { ...how, text: `${text}\n[${lost.toModel}]`, tellsPerson: lost.toPerson };
}

/** What a job has printed, whole or its beginning and its end. A short output is one piece in the store, as that of a command is. */
async function printedBy(
  kernel: KernelAccess,
  { job, total }: { readonly job: JobRecord; readonly total: number },
  room: number,
  shorten: ShortenOutput | undefined,
): Promise<string> {
  const [only, second] = job.log;
  if (job.state !== "running" && only !== undefined && second === undefined) {
    const short = await shorten?.(only, room);
    return typeof short === "string" ? readable(short).trimEnd() : part(kernel, only, room);
  }
  const read = async (from: number, bytes: number) => {
    const { data_hex } = await kernel.jobRead(job.job_id, from, Math.max(1, bytes));
    return Buffer.from(data_hex, "hex");
  };
  if (total <= room) return readable((await read(0, room)).toString("utf8")).trimEnd();
  const forHead = Math.floor(room * HEAD_SHARE);
  const [head, tail] = [
    await read(0, forHead),
    await read(total - (room - forHead), room - forHead),
  ];
  const [first, last] = [firstBytes(head, forHead), wholePiece(tail, room, false).text];
  const left = total - Buffer.byteLength(first) - Buffer.byteLength(last);
  const note = `[${left} of ${total} bytes are left out here. All of it: the job tool, read ${job.job_id}]`;
  return `${readable(first).trimEnd()}\n${note}\n${readable(last).trimEnd()}`;
}

function requestOf(values: Values): ActionRequest {
  return {
    permission: "process_exec",
    tool_class: "shell",
    command: { shell: String(values.command) },
    ...(typeof values.folder === "string" ? { folder: values.folder } : {}),
  };
}

/** For the trace. `isCut`: the model did not get all of it. The kernel has kept both streams whole. */
function factsOf({ end, code, stdout, stderr }: CommandEnd, isCut: boolean): WorkFacts {
  const longer = stdout.bytes >= stderr.bytes ? stdout : stderr;
  return {
    sandboxed: true,
    ...(end === "exited" && code !== null ? { exitCode: code } : {}),
    outputBytes: stdout.bytes + stderr.bytes,
    ...(isCut ? { handle: `evidence://${longer.sha256}` } : {}),
  };
}

/** The command has ended, one way or the other, so what it changed is done. */
function verdict(end: Pick<CommandEnd, "end" | "code">): Pick<Outcome, "ok" | "code" | "effect"> {
  const effect = "done";
  if (end.end === "exited" && end.code === 0) return { ok: true, effect };
  const codes = {
    exited: "ERR_EXIT_CODE",
    signal: "ERR_COMMAND_KILLED",
    deadline: "ERR_TOOL_TIMEOUT",
    output_limit: "ERR_OUTPUT_LIMIT",
    stopped: "ERR_TOOL_STOPPED",
  } as const;
  return { ok: false, code: codes[end.end], effect };
}

/** The first line of every answer: how the command ended, and how long it took. */
export function headline(
  end: Pick<CommandEnd, "end" | "code" | "duration_ms" | "left_behind">,
): string {
  const how = {
    exited: `exit ${end.code}`,
    signal: `killed by signal ${end.code}`,
    deadline: "stopped, because its time was over",
    output_limit: "stopped, because it wrote too much",
    stopped: "stopped",
  }[end.end];
  const left = end.left_behind > 0 ? `, ${end.left_behind} programs left behind were ended` : "";
  return `[${how}, ${(end.duration_ms / 1_000).toFixed(1)} s${left}]`;
}

/** What a command has printed, as far as there is room. */
interface ShownOutput {
  readonly printed: string;
  readonly isCut: boolean;
}

const forModel = (
  request: ActionRequest,
  end: CommandEnd,
  { printed, isCut }: ShownOutput,
): Outcome => ({ ...answered(request, end, printed), facts: factsOf(end, isCut) });

async function shownOf(
  kernel: KernelAccess,
  end: CommandEnd,
  outputBytes: number,
  shorten: ShortenOutput | undefined,
): Promise<ShownOutput> {
  const room = Math.max(1_000, outputBytes - FRAME_BYTES);
  // Both streams fit whole, or the shorter one stays whole as far as half of the room.
  const { stdout, stderr } = end;
  const forErrors = Math.min(stderr.bytes, Math.max(room / 2, room - stdout.bytes));
  const shown = async (stream: CommandEnd["stdout"], most: number) => {
    const short = await shorten?.(stream, most);
    return typeof short === "string" ? readable(short).trimEnd() : part(kernel, stream, most);
  };
  const forOut = Math.floor(room - forErrors);
  const out = await shown(stdout, forOut);
  const errors = await shown(stderr, Math.floor(forErrors));
  const parts = [...(out === "" ? [] : [out]), ...(errors === "" ? [] : ["[stderr]", errors])];
  const isCut = stdout.bytes > forOut || stderr.bytes > forErrors;
  return { printed: parts.join("\n"), isCut };
}

async function forScript(kernel: KernelAccess, end: CommandEnd): Promise<Outcome> {
  const read = async (stream: CommandEnd["stdout"]) =>
    stream.bytes === 0
      ? ""
      : firstBytes((await wholeBlob(kernel, stream.sha256, SCRIPT_BYTES)).bytes, SCRIPT_BYTES);
  const [stdout, stderr] = [await read(end.stdout), await read(end.stderr)];
  const value = {
    ...{ end: end.end, code: end.code, stdout, stderr, ms: end.duration_ms },
    // Written into a file, the signs in the place of a secret would be the end of it.
    ...(end.stdout.is_redacted ? { hidden: true } : {}),
  };
  return { ...verdict(end), text: headline(end), value, facts: factsOf(end, false) };
}

/** One stream, whole or its beginning and its end, with the handle of all of it. */
async function part(
  kernel: KernelAccess,
  stream: Pick<CommandEnd["stdout"], "sha256" | "bytes">,
  room: number,
): Promise<string> {
  const { sha256, bytes } = stream;
  if (bytes === 0) return "";
  if (bytes <= room)
    return readable((await wholeBlob(kernel, sha256, bytes)).bytes.toString("utf8")).trimEnd();
  const forHead = Math.floor(room * HEAD_SHARE);
  const forTail = Math.max(1, room - forHead);
  const head = await kernel.blob(sha256, 0, Math.max(1, forHead));
  const tail = await kernel.blob(sha256, bytes - forTail, forTail);
  const [first, last] = [firstBytes(head.bytes, forHead), lastBytes(tail.bytes, forTail)];
  const left = bytes - Buffer.byteLength(first) - Buffer.byteLength(last);
  const note = `[${left} of ${bytes} bytes are left out here. All of it: read evidence://${sha256}]`;
  return `${readable(first).trimEnd()}\n${note}\n${readable(last).trimEnd()}`;
}
