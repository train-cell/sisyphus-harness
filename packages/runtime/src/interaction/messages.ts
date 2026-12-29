/**
 * Messages that wait for a session (plan 7.6). A steering message is for the run that works now and comes after its current
 * tool call. A queued one waits until the task ends and then begins the next. The end of a job is told in the same way.
 *
 * They are rows in the ledger, so they outlive the surface, the worker and the kernel. The event that brings one into the
 * conversation takes it out of the line in the same transaction (`KeptMessage.delivers`): it comes once, and never not at all.
 *
 * A message is words. It can narrow a task or turn it, and it gives no right: contract, gate and kernel stay as they are.
 */
import { randomUUID } from "node:crypto";
import type { ContractTypes, JsonValue, KernelClient, OutboxRecord } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import { type JobEnd, jobReport, readJobEnd } from "../jobs/report.ts";
import { JobWatches } from "../jobs/watch.ts";
import type { Inbox, WaitingMessage } from "../loop/ports.ts";

type Redact = (text: string) => string;

export type Kernel = Pick<KernelClient, "call">;

export type SessionMessage = {
  readonly id: string;
  /** Who began it: a person, or a job that has ended. */
  readonly text: string;
} & (
  | { readonly kind: "steer"; readonly runId: string }
  | { readonly kind: "queue" }
  | { readonly kind: "job"; readonly job: JobEnd }
  /** Lines of a watched job that have one of the words of its watch: the run is told them as words of the program. */
  | { readonly kind: "watch"; readonly runId: string }
  /** What a helper has said that worked beside the run. */
  | { readonly kind: "helper"; readonly runId: string }
);

/** Longer words belong into a file, which the message names. */
export const MAX_MESSAGE_CHARS = 100_000;
/** More than anybody writes before a task ends. */
const MOST_WAITING = 1_000;
const ENDED: readonly ContractTypes["RunState"][] = [
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
];

export const hasEnded = (state: ContractTypes["RunState"]): boolean => ENDED.includes(state);

export interface Sent {
  readonly id: string;
  /** A steering message for a run that had ended is a queued one. */
  readonly kind: "steer" | "queue";
}

export class SessionMessages {
  readonly sessionId: string;
  readonly #kernel: Kernel;
  readonly #redact: Redact;

  /**
   * `kernel` is a connection of the system. `redact` is for what a job has printed: the kernel takes the stored secrets out of it, and nobody
   * but the tools knows how any other credential looks. Whoever gives the messages to a model names it.
   */
  constructor(kernel: Kernel, sessionId: string, redact: Redact = (text) => text) {
    this.#kernel = kernel;
    this.sessionId = sessionId;
    this.#redact = redact;
  }

  /**
   * Words for the run that works now. The same key again is the same message, for a surface that is not sure whether the first
   * attempt arrived.
   */
  async steer(runId: string, text: string, key: string = randomUUID()): Promise<Sent> {
    checked(text);
    const stateNow = async () => {
      const run = await this.#kernel.call("run.get", { run_id: runId });
      if (run.session_id === this.sessionId) return run.state;
      throw new RuntimeError("ERR_NOT_FOUND", "this session has no such run");
    };
    await stateNow();
    // It is the same message whether the run has ended or not: the run may end between two attempts. What a run did not read before
    // its end is a queued message (`SessionQueue.waiting`).
    const { outbox_id: id } = await this.#send(key, { kind: "steer", run_id: runId, text });
    // Only now it is known: a run that ended while the words were written down has not read them.
    const isLeft =
      hasEnded(await stateNow()) && (await this.#rows()).some((row) => row.outbox_id === id);
    return { id, kind: isLeft ? "queue" : "steer" };
  }

  /** Words for later: they begin the next task when this one has ended. */
  async queue(text: string, key: string = randomUUID()): Promise<Sent> {
    checked(text);
    return { id: (await this.#send(key, { kind: "queue", text })).outbox_id, kind: "queue" };
  }

  /**
   * What a helper has said, for the run that has asked it. The first words of a helper count: whoever goes on after a crash and does not
   * know whether they were written down writes them again, and nothing comes twice. Null: they were there already.
   */
  async helped(runId: string, helper: string, text: string): Promise<string | null> {
    try {
      const payload = { kind: "helper", run_id: runId, helper, text };
      return (await this.#send(`helper/${runId}/${helper}`, payload)).outbox_id;
    } catch (error) {
      if ((error as { code?: unknown }).code === "ERR_COMMAND_CONFLICT") return null;
      throw error;
    }
  }

  /** Everything that waits, oldest first. */
  async waiting(): Promise<readonly SessionMessage[]> {
    return (await this.#rows()).map((row) => messageOf(row, this.#redact));
  }

  async #rows(): Promise<readonly OutboxRecord[]> {
    const target = targetOf(this.sessionId);
    return this.#kernel.call("ledger.outbox_pending", { target, limit: MOST_WAITING });
  }

  /** Takes a message back, also one that nobody can read. False when it is not in the line any more. */
  async withdraw(id: string): Promise<boolean> {
    const mine = (await this.#rows()).some((row) => row.outbox_id === id);
    if (!mine) return false;
    try {
      await this.#kernel.call("ledger.outbox_ack", { outbox_id: id });
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === "ERR_INVALID_TRANSITION") return false;
      throw error;
    }
  }

  /**
   * The watches of one run. They keep the words and write down the lines that have one of them; `inboxOf` gives them to the run with the
   * same watches, so the lines come between two calls of the model.
   */
  watchesOf(runId: string, options: { readonly now?: () => number } = {}): JobWatches {
    return new JobWatches({
      kernel: this.#kernel,
      runId,
      enqueue: (key, payload) => this.#send(key, payload),
      redact: this.#redact,
      now: options.now ?? Date.now,
    });
  }

  /**
   * What a run takes while it works: words for this run, the ends of jobs of the session, what its helpers have said, and the watched lines of
   * this run. The lines of the watches are read first, so a line printed before the model's next call is among what it takes.
   */
  inboxOf(runId: string, watches?: JobWatches): Inbox {
    return async () => {
      await watches?.collect();
      const messages = await this.waiting();
      return messages.flatMap((message): WaitingMessage[] => {
        if (message.kind === "job") {
          return [{ id: message.id, text: message.text, holds: false, job: message.job }];
        }
        if (message.kind === "watch" || message.kind === "helper") {
          return message.runId === runId
            ? [{ id: message.id, text: message.text, holds: false }]
            : [];
        }
        const { id, text } = message;
        return message.kind === "steer" && message.runId === runId
          ? [{ id, text, holds: true }]
          : [];
      });
    };
  }

  async #send(key: string, payload: JsonValue): Promise<OutboxRecord> {
    const { outbox } = await this.#kernel.call("ledger.outbox_enqueue", {
      target: targetOf(this.sessionId),
      key: `session/${this.sessionId}/${key}`,
      payload,
      next_retry_utc: new Date().toISOString(),
    });
    return outbox;
  }
}

/** As `outbox::session_target` in the ledger. */
const targetOf = (sessionId: string) => `session/${sessionId}`;

function checked(text: string): void {
  if (text.trim() === "") throw new RuntimeError("ERR_MESSAGE_EMPTY", "the message has no words");
  if (text.length > MAX_MESSAGE_CHARS) {
    throw new RuntimeError(
      "ERR_MESSAGE_TOO_LONG",
      `a message has at most ${MAX_MESSAGE_CHARS} characters; put the rest into a file and name it`,
    );
  }
}

function messageOf({ outbox_id: id, payload }: OutboxRecord, redact: Redact): SessionMessage {
  const { kind, text, run_id: runId } = payload as { readonly [member: string]: JsonValue };
  if (kind === "job") {
    const job = readJobEnd(payload, redact);
    return { id, kind, job, text: jobReport(job) };
  }
  if (typeof text === "string" && kind === "queue") return { id, kind, text };
  const isForRun = kind === "watch" || kind === "helper";
  if (typeof text === "string" && isForRun && typeof runId === "string") {
    return { id, kind, runId, text };
  }
  if (typeof text === "string" && kind === "steer" && typeof runId === "string") {
    return { id, kind, runId, text };
  }
  throw new RuntimeError("ERR_MESSAGE_DAMAGED", `the waiting message ${id} cannot be read`);
}
