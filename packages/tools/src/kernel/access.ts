/**
 * What the tools need from the kernel: its word about an action, a command in the sandbox, and stored output. There is one
 * connection for questions and one for commands, because a connection answers one call after the other, and a command that
 * runs must not keep anybody from stopping it.
 */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  KernelClient,
  KernelError,
  type MethodParams,
  type MethodResults,
} from "@harness/protocol";
import { isCommandRun, type NamedFiles, type RunGrant } from "@harness/runtime";
import { codeOf, messageOf, ToolError } from "../errors.ts";
import type { PermissionAnswer } from "../run/approver.ts";
import { digestsOf, type FilesYes } from "../run/file-asks.ts";
import { type ActionRequest, COMMANDS } from "../tool.ts";

export type CommandEnd = MethodResults["trust.run_sandboxed"];
export type JobRecord = MethodResults["jobs.start"];
export type JobOutput = MethodResults["jobs.read"];

export interface CommandAsk {
  readonly request: ActionRequest;
  readonly wallMs: number;
  readonly approvalId?: string;
}

export interface Blob {
  readonly bytes: Buffer;
  readonly total: number;
}

export interface KernelAccess {
  /** What the rules of now say. Nothing is remembered. */
  check(request: ActionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  /** The files of the project that a command names, as far as they are there now. None for a command that only reads or that the rules refuse. */
  named(request: ActionRequest, signal: AbortSignal): Promise<NamedFiles>;
  /**
   * Runs a command in the sandbox, or in a place of the owner when it asks for one, and waits for its end, also after the
   * signal: then the command is stopped first. An error says whether something may have happened.
   */
  command(ask: CommandAsk, signal: AbortSignal): Promise<CommandEnd>;
  /**
   * Uses the yes of a person to files, right before the tool acts. The kernel looks at the files again: when one of them is not what the person has
   * seen, the yes is worth nothing, and this throws.
   */
  useFiles(yes: FilesYes): Promise<void>;
  /** A piece of stored content of this project. */
  blob(sha256: string, offset: number, length: number): Promise<Blob>;
  /** The run as the record has it, for the model. */
  status(): Promise<RunStatus>;
  /** Starts a command that goes on after its turn. The answer is the job as it is at its start. */
  job(ask: CommandAsk, signal: AbortSignal): Promise<JobRecord>;
  /** The jobs of the session of this run, newest first, without the commands that the person has run by themselves. */
  jobs(): Promise<JobRecord[]>;
  /** A part of the output of a job of this session, from `offset`, with the job as it is now. */
  jobRead(jobId: string, offset: number, limit: number): Promise<JobOutput>;
  /** Asks a job of this session to end. False when it has ended already. */
  jobStop(jobId: string): Promise<boolean>;
  /** Whoever waited for this job knows how it has ended, so the message about it goes away unread. */
  jobTold(jobId: string): Promise<void>;
}

export type RunStatus = {
  state: string;
  mode: string;
  goal: string;
  editable_scope: string[];
  checks: { check_id: string; description: string; required: boolean }[];
  open_effects: { kind: string; target: string; state: string }[];
};

export interface KernelToolsOptions {
  readonly appHome: string;
  readonly run: RunGrant["run"];
  readonly deadlineMs?: number;
}

const OPEN = ["prepared", "dispatched", "unknown"];
/** More than the kernel needs to end a command after its time: asking, killing, looking, storing. */
const AFTER_WALL_MS = 60_000;
/** The same for a place of the owner: Docker or another computer has its own time to answer, before the command and after it. */
const AFTER_PLACE_MS = 150_000;
const STOP_AGAIN_MS = 200;
/** What the kernel says of a command with more names than it looks at (`crates/harness-kernel/src/named_files.rs`). */
const TOO_MANY = /^\d+ more names were not looked at/;
/** The most jobs that the model sees in one list. */
const MOST_JOBS = 50;
/** The most messages that wait for one session, as `packages/runtime/src/interaction/messages.ts` reads them. */
const MOST_WAITING = 1_000;

export class KernelTools implements KernelAccess {
  readonly #run: RunGrant["run"];
  readonly #questions: KernelClient;
  readonly #commands: KernelClient;
  readonly #deadlineMs: number;
  #last: Promise<unknown> = Promise.resolve();

  private constructor(
    options: KernelToolsOptions,
    questions: KernelClient,
    commands: KernelClient,
  ) {
    this.#run = options.run;
    this.#questions = questions;
    this.#commands = commands;
    this.#deadlineMs = options.deadlineMs ?? 30_000;
  }

  static async connect(options: KernelToolsOptions): Promise<KernelTools> {
    const { appHome } = options;
    const questions = await KernelClient.connect({ appHome, as: "system" });
    try {
      const commands = await KernelClient.connect({ appHome, as: "system" });
      return new KernelTools(options, questions, commands);
    } catch (error) {
      questions.close();
      throw error;
    }
  }

  close(): void {
    this.#questions.close();
    this.#commands.close();
  }

  check(request: ActionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    return this.#check({ request }, signal);
  }

  async named(request: ActionRequest, signal: AbortSignal): Promise<NamedFiles> {
    const { files = [], only_reads } = await this.#check({ request, files: true }, signal);
    // It changes none of them. What becomes of them meanwhile is the work of somebody else, such as a server with its log.
    if (only_reads === true) return { paths: [], isAll: true };
    const names = files.map(({ name }) => name);
    return {
      // Under the empty name stands what the kernel could not look at. A whole path is a file in the folder for results, which is not the project.
      paths: names.filter((name) => name !== "" && !isAbsolute(name)),
      isAll: !files.some(({ name, content }) => name === "" && TOO_MANY.test(content)),
    };
  }

  async #check(
    question: Omit<MethodParams["trust.check_permission"], "run_id">,
    signal: AbortSignal,
  ): Promise<PermissionAnswer> {
    const { run_id } = this.#run;
    try {
      return await this.#questions.call(
        "trust.check_permission",
        { run_id, ...question },
        { deadlineMs: this.#deadlineMs, signal },
      );
    } catch (error) {
      // Whoever asked was stopped. That says nothing about the kernel or the record, and a question changes nothing.
      if (signal.aborted && codeOf(error, "") === "ERR_ABORTED")
        throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before it began", "none");
      throw error;
    }
  }

  job(ask: CommandAsk, signal: AbortSignal): Promise<JobRecord> {
    const mine = this.#last.then(() => this.#job(ask, signal));
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  async #job(ask: CommandAsk, signal: AbortSignal): Promise<JobRecord> {
    if (signal.aborted) {
      throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before the job began", "none");
    }
    const { run_id, lease_epoch } = this.#run;
    const before = await this.#openCommands();
    try {
      return await this.#commands.call(
        "jobs.start",
        {
          run_id,
          lease_epoch,
          request: ask.request,
          // As the person was asked. The kernel ends a job at the deadline of its run, when that comes first.
          wall_ms: ask.wallMs,
          ...(ask.approvalId === undefined ? {} : { approval_id: ask.approvalId }),
        },
        { deadlineMs: ask.wallMs + AFTER_WALL_MS },
      );
    } catch (error) {
      const effect = await this.#fate(error, before);
      throw new ToolError(codeOf(error, "ERR_TOOL_FAILED"), messageOf(error), effect);
    }
  }

  async jobs(): Promise<JobRecord[]> {
    const { session_id, run_id } = this.#run;
    const listed = await this.#questions.call("jobs.list", { session_id, limit: MOST_JOBS });
    const ofPerson = new Set<string>();
    for (const other of new Set(listed.map((job) => job.run_id))) {
      if (other === run_id) continue;
      const { contract } = await this.#questions.call("run.get", { run_id: other });
      if (isCommandRun(contract)) ofPerson.add(other);
    }
    // What the person wants a model to know of these stands in the conversation, and `!!` is there to keep one from it.
    return listed.filter((job) => !ofPerson.has(job.run_id));
  }

  async jobRead(jobId: string, offset: number, limit: number): Promise<JobOutput> {
    const output = await this.#questions.call("jobs.read", { job_id: jobId, offset, limit });
    this.#ofThisSession(output.job);
    return output;
  }

  async jobStop(jobId: string): Promise<boolean> {
    // Looked at first: a job of another session is not this run's to stop, and a plan stops no job that another run has started.
    const { job } = await this.#questions.call("jobs.read", { job_id: jobId, offset: 0, limit: 1 });
    this.#ofThisSession(job);
    if (this.#run.contract.mode === "plan" && job.run_id !== this.#run.run_id) {
      throw new ToolError(
        "ERR_TOOL_PLAN",
        "in a plan a job that another run has started is not stopped",
        "none",
      );
    }
    return (await this.#questions.call("jobs.stop", { job_id: jobId })).stopped;
  }

  async jobTold(jobId: string): Promise<void> {
    const target = `session/${this.#run.session_id}`;
    const waiting = await this.#questions.call("ledger.outbox_pending", {
      target,
      limit: MOST_WAITING,
    });
    for (const { outbox_id, payload } of waiting) {
      const { kind, job_id } = payload as { readonly kind?: unknown; readonly job_id?: unknown };
      if (kind !== "job" || job_id !== jobId) continue;
      await this.#questions.call("ledger.outbox_ack", { outbox_id });
    }
  }

  #ofThisSession(job: JobRecord): void {
    if (job.session_id !== this.#run.session_id) {
      throw new ToolError("ERR_NOT_FOUND", "this session has no such job", "none");
    }
  }

  /** One command at a time: stopping means every command of the run, so there is never a second one that it would hit. */
  command(ask: CommandAsk, signal: AbortSignal): Promise<CommandEnd> {
    const mine = this.#last.then(() => this.#command(ask, signal));
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  async #command(ask: CommandAsk, signal: AbortSignal): Promise<CommandEnd> {
    const refuseIfStopped = () => {
      if (!signal.aborted) return;
      throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before the command began", "none");
    };
    refuseIfStopped();
    const ended = new AbortController();
    const stopper = () => void this.#stop(ended.signal);
    const { run_id, lease_epoch } = this.#run;
    const before = await this.#openCommands();
    refuseIfStopped();
    signal.addEventListener("abort", stopper, { once: true });
    try {
      const { permission, target, command, folder } = ask.request;
      const about = {
        run_id,
        lease_epoch,
        wall_ms: ask.wallMs,
        command_id: randomUUID(),
        ...(ask.approvalId === undefined ? {} : { approval_id: ask.approvalId }),
      };
      if (permission === "process_exec") {
        const time = { deadlineMs: ask.wallMs + AFTER_WALL_MS };
        const request = { ...about, request: ask.request };
        return await this.#commands.call("trust.run_sandboxed", request, time);
      }
      const time = { deadlineMs: ask.wallMs + AFTER_PLACE_MS };
      // A place of the owner (D71). What it may do there is written in its entry, and not here.
      const words = { place: target ?? "", argv: command?.argv ?? [] };
      const inside = folder === undefined ? {} : { folder };
      return await this.#commands.call("trust.run_place", { ...about, ...words, ...inside }, time);
    } catch (error) {
      const effect = await this.#fate(error, before);
      // The kernel has a code of its own for a stop in each step before the command begins.
      if (effect === "none") refuseIfStopped();
      throw new ToolError(codeOf(error, "ERR_TOOL_FAILED"), messageOf(error), effect);
    } finally {
      ended.abort();
      signal.removeEventListener("abort", stopper);
    }
  }

  /** Again and again until the command has ended: the first call may come before the kernel has started it. */
  async #stop(ended: AbortSignal): Promise<void> {
    while (!ended.aborted) {
      try {
        const { run_id } = this.#run;
        await this.#questions.call("trust.kill_sandbox", { run_id }, { deadlineMs: 5_000 });
      } catch {
        // intentionally ignored: the next round tries again, and the command has its own time limit in the kernel
      }
      await pause(STOP_AGAIN_MS);
    }
  }

  /** A refusal of the kernel before the command began has done nothing. The record of the kernel says which one it was. */
  async #fate(error: unknown, before: number | null): Promise<"none" | "unknown"> {
    if (!(error instanceof KernelError) || error.outcome === "unknown_outcome") return "unknown";
    if (error.outcome === "not_sent") return "none";
    const now = await this.#openCommands();
    return now === null || before === null || now > before ? "unknown" : "none";
  }

  /** Commands of the run whose outcome is open, or null when the kernel does not say. */
  async #openCommands(): Promise<number | null> {
    try {
      const { run_id } = this.#run;
      const { effects } = await this.#questions.call(
        "run.review",
        { run_id },
        { deadlineMs: 5_000 },
      );
      const commands: readonly string[] = COMMANDS;
      return effects.filter(({ kind, state }) => commands.includes(kind) && OPEN.includes(state))
        .length;
    } catch {
      // intentionally ignored: not knowing is an answer here, and it counts as the worse one
      return null;
    }
  }

  async useFiles({ request, change, approvalId }: FilesYes): Promise<void> {
    const { run_id, lease_epoch } = this.#run;
    try {
      await this.#questions.call(
        "trust.approval_use",
        {
          ...{ command_id: randomUUID(), run_id, lease_epoch, request, approval_id: approvalId },
          ...(change === undefined ? {} : { change: digestsOf(change) }),
        },
        { deadlineMs: this.#deadlineMs },
      );
    } catch (error) {
      // The tool has not begun, whatever became of the yes.
      const text = `${messageOf(error)}. Nothing was done.`;
      throw new ToolError(codeOf(error, "ERR_TOOL_FAILED"), text, "none");
    }
  }

  async blob(sha256: string, offset: number, length: number): Promise<Blob> {
    const project_id = this.#run.contract.project.project_id;
    const blob = await this.#questions.call(
      "store.get_blob",
      { sha256, project_id, offset, length },
      { deadlineMs: this.#deadlineMs },
    );
    return { bytes: Buffer.from(blob.data_hex, "hex"), total: blob.total };
  }

  async status(): Promise<RunStatus> {
    const { run_id } = this.#run;
    const { run, effects } = await this.#questions.call("run.review", { run_id });
    const { mode, goal, editable_scope, acceptance_checks } = run.contract;
    return {
      state: run.state,
      mode,
      goal,
      editable_scope,
      checks: acceptance_checks.map(({ check_id, description, required }) => ({
        check_id,
        description,
        required,
      })),
      open_effects: effects
        .filter(({ state }) => OPEN.includes(state))
        .map(({ kind, target, state }) => ({ kind, target, state })),
    };
  }
}

/** Stored content from the start, up to a limit. */
export async function wholeBlob(
  kernel: Pick<KernelAccess, "blob">,
  sha256: string,
  limit: number,
): Promise<Blob> {
  const pieces: Buffer[] = [];
  let at = 0;
  let total = 0;
  do {
    const piece = await kernel.blob(sha256, at, Math.min(PIECE_BYTES, limit - at));
    if (piece.bytes.length === 0) break;
    pieces.push(piece.bytes);
    at += piece.bytes.length;
    total = piece.total;
  } while (at < Math.min(total, limit));
  return { bytes: Buffer.concat(pieces), total };
}

/** What the kernel gives in one answer. */
export const PIECE_BYTES = 1 << 20;
