/**
 * The next task of a session (plan 7.6 "Queue"). A queued message begins it as soon as the run before it has ended. The run gets
 * its ID from the message, and the message leaves the line with the first words of that run. So nothing is lost and nothing is
 * begun twice, wherever a surface, a worker or the kernel stops.
 */
import { createHash } from "node:crypto";
import type { ContractTypes } from "@harness/protocol";
import { codeOf } from "../errors.ts";
import type { RunGrant } from "../kernel/kernel-store.ts";
import type { TaskContract } from "../loop/ports.ts";
import { hasEnded, type Kernel, type SessionMessage, SessionMessages } from "./messages.ts";

export interface NextTask {
  readonly message: SessionMessage;
  readonly contract: TaskContract;
  /**
   * The run with the token for its worker. The worker gets the ID of the message as `RunDeps.goalMessage`. Null when somebody else
   * has begun the run: another surface, whose worker lives, or one that stopped. Then whoever goes on takes it over like any other run.
   */
  readonly grant: RunGrant | null;
}

export type ContractFor = (
  message: SessionMessage,
  runId: string,
) => TaskContract | Promise<TaskContract>;

export class SessionQueue {
  readonly #kernel: Kernel;
  readonly #messages: SessionMessages;

  constructor(kernel: Kernel, sessionId: string) {
    this.#kernel = kernel;
    this.#messages = new SessionMessages(kernel, sessionId);
  }

  /** What would begin the next task, oldest first. Words for a run that ended before it read them are here too. */
  async waiting(): Promise<readonly SessionMessage[]> {
    const queued: SessionMessage[] = [];
    for (const message of await this.#messages.waiting()) {
      const isLeft = message.kind === "steer" && hasEnded(await this.#stateOf(message.runId));
      if (message.kind === "queue" || isLeft) queued.push(message);
    }
    return queued;
  }

  /**
   * Begins the next task, or gives null: nothing waits, or a run of the session still works. `contractFor` says what the message
   * may do. It starts from the contract of the session and not from the message, which gives no right.
   */
  async startNext(contractFor: ContractFor): Promise<NextTask | null> {
    for (const message of await this.waiting()) {
      const runId = runOf(message);
      const begun = await this.#find(runId);
      if (begun !== null) {
        // The message still waits, so this run has not said its first words.
        if (!hasEnded(begun.state)) return { message, contract: begun.contract, grant: null };
        // It ended before that, for example because somebody cancelled it. Its receipt says why, and no task begins twice.
        await this.#messages.withdraw(message.id);
        continue;
      }
      if (await this.#isBusy()) return null;
      const contract = await contractFor(message, runId);
      return { message, ...(await this.#begin(contract)) };
    }
    return null;
  }

  /** Every attempt is a command of its own, so that of two surfaces only one gets the token, and with it the work. */
  async #begin(contract: TaskContract): Promise<Omit<NextTask, "message">> {
    try {
      return { contract, grant: await this.#kernel.call("run.submit", { contract }) };
    } catch (error) {
      const other =
        codeOf(error) === "ERR_COMMAND_CONFLICT" ? await this.#find(contract.run_id) : null;
      if (other === null) throw error;
      return { contract: other.contract, grant: null };
    }
  }

  /** A task that waits for an answer or for a worker has not ended either. */
  async #isBusy(): Promise<boolean> {
    const session_id = this.#messages.sessionId;
    const of = { session_id, after: 0, limit: 0 };
    return (await this.#kernel.call("ledger.session_entries", of)).open_runs.length > 0;
  }

  async #stateOf(runId: string): Promise<ContractTypes["RunState"]> {
    return (await this.#kernel.call("run.get", { run_id: runId })).state;
  }

  async #find(runId: string): Promise<ContractTypes["Run"] | null> {
    try {
      return await this.#kernel.call("run.get", { run_id: runId });
    } catch (error) {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    }
  }
}

/** One message, one run. */
export function runOf(message: SessionMessage): string {
  return `run-q${createHash("sha256").update(message.id).digest("hex").slice(0, 24)}`;
}
