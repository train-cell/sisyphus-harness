/**
 * What the tools need from the kernel: its word about an action, a command in the sandbox, and stored output. There is one
 * connection for questions and one for commands, because a connection answers one call after the other, and a command that
 * runs must not keep anybody from stopping it.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { KernelClient, KernelError, type MethodResults } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import { codeOf, messageOf, ToolError } from "../errors.ts";
import type { PermissionAnswer } from "../run/approver.ts";
import type { ActionRequest } from "../tool.ts";

export type CommandEnd = MethodResults["trust.run_sandboxed"];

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
  /**
   * Runs a command in the sandbox and waits for its end, also after the signal: then the command is stopped first. An error
   * says whether something may have happened.
   */
  command(ask: CommandAsk, signal: AbortSignal): Promise<CommandEnd>;
  /** A piece of stored content of this project. */
  blob(sha256: string, offset: number, length: number): Promise<Blob>;
  /** The run as the record has it, for the model. */
  status(): Promise<RunStatus>;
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
const STOP_AGAIN_MS = 200;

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

  async check(request: ActionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    const { run_id } = this.#run;
    try {
      return await this.#questions.call(
        "trust.check_permission",
        { run_id, request },
        { deadlineMs: this.#deadlineMs, signal },
      );
    } catch (error) {
      // Whoever asked was stopped. That says nothing about the kernel or the record, and a question changes nothing.
      if (signal.aborted && codeOf(error, "") === "ERR_ABORTED")
        throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before it began", "none");
      throw error;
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
      return await this.#commands.call(
        "trust.run_sandboxed",
        {
          run_id,
          lease_epoch,
          request: ask.request,
          wall_ms: ask.wallMs,
          command_id: randomUUID(),
          ...(ask.approvalId === undefined ? {} : { approval_id: ask.approvalId }),
        },
        { deadlineMs: ask.wallMs + AFTER_WALL_MS },
      );
    } catch (error) {
      const effect = await this.#fate(error, before);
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
      return effects.filter(({ kind, state }) => kind === "process_exec" && OPEN.includes(state))
        .length;
    } catch {
      // intentionally ignored: not knowing is an answer here, and it counts as the worse one
      return null;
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
