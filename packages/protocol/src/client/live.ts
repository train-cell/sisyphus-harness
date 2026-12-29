/**
 * The live source of a follow (see follow.ts). A subscription is one connection of its own: it calls `run.events`
 * with `follow: true`, and then the kernel sends the notifications of the run on that connection. A connection with
 * no message for `keepAliveMs` is a lost connection. A stale lease ends it for good: `onStale` is told, and the
 * follow does not reconnect.
 */
import type { ContractTypes } from "../contracts.generated.ts";
import type { JsonValue } from "../reader.ts";
import { contract, int, object, str } from "./checks.ts";
import { KernelError } from "./errors.ts";
import {
  type EventSource,
  endedAt,
  type LiveMessage,
  type RunReset,
  type Subscription,
} from "./follow.ts";
import { METHODS } from "./methods.ts";
import type { Wire } from "./wire.ts";

/** No message for this long is a lost connection. The kernel sends a keep-alive every 30 seconds. */
export const KEEPALIVE_LOST_MS = 90_000;
/** The most events that the kernel gives in one answer. */
const PAGE = 500;

export interface LiveOptions {
  readonly keepAliveMs: number;
  readonly deadlineMs: number;
  /** Called when a connection ends with ERR_STALE_LEASE, so that the client can stop. */
  readonly onStale: (error: KernelError) => void;
}

/** Opens a connection whose notifications go to `notify`. */
export type OpenWire = (notify: (method: string, params: JsonValue) => void) => Promise<Wire>;

type RunEvent = ContractTypes["RunEvent"];
type Item = { readonly message: LiveMessage } | { readonly error: KernelError };

const eventCheck = contract("RunEvent");
const resetCheck = object({ run_id: str, cursor: int, snapshot: contract("Run") });

/** A notification as a message of the subscription. Undefined for a method that a follow does not use. */
function messageOf(method: string, params: JsonValue): LiveMessage | undefined | "invalid" {
  if (method === "kernel.keepalive") return { kind: "alive" };
  try {
    if (method === "run.event") {
      const event: RunEvent = eventCheck(params, "");
      return { kind: "event", event };
    }
    if (method === "run.reset") {
      const reset: RunReset = resetCheck(params, "");
      return { kind: "reset", reset };
    }
  } catch {
    return "invalid";
  }
  return undefined;
}

/** The error of a connection that ended, by the code the wire ended it with. */
function endedBy(code: string): KernelError {
  if (code === "ERR_STALE_LEASE") {
    return new KernelError({
      code,
      message: "the run has a newer lease; this token belongs to an older one",
      outcome: "not_sent",
    });
  }
  return new KernelError({
    code,
    message: `the connection of the follow ended: ${code}`,
    outcome: "unknown_outcome",
  });
}

/**
 * The messages of one subscription, in order. An error is delivered after the messages that came before it. What comes
 * live is held back until `begin`: it may arrive in the same piece as the answer, and is read before anybody who waits
 * for the answer has it, but it belongs after the answer.
 */
class Mailbox {
  readonly #items: Item[] = [];
  #held: Item[] | undefined = [];
  #waiting: ((item: Item) => void) | undefined;

  /** Gives the messages of the answer, and then everything that came meanwhile. */
  begin(answer: readonly LiveMessage[]): void {
    const live = this.#held ?? [];
    this.#held = undefined;
    for (const message of answer) this.#push({ message });
    for (const item of live) this.#push(item);
  }

  put(message: LiveMessage): void {
    this.#push({ message });
  }

  fail(error: KernelError): void {
    this.#push({ error });
  }

  #push(item: Item): void {
    if (this.#held !== undefined) {
      this.#held.push(item);
      return;
    }
    const waiting = this.#waiting;
    if (waiting === undefined) {
      this.#items.push(item);
      return;
    }
    this.#waiting = undefined;
    waiting(item);
  }

  /** Waits for the next message. Rejects when none came for `timeoutMs` (a lost connection), or on abort. */
  take(timeoutMs: number, signal: AbortSignal): Promise<LiveMessage> {
    const queued = this.#items.shift();
    if (queued !== undefined) return settled(queued);
    return new Promise<LiveMessage>((resolve, reject) => {
      const finish = (item: Item): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        if ("error" in item) reject(item.error);
        else resolve(item.message);
      };
      const timer = setTimeout(() => {
        this.#waiting = undefined;
        signal.removeEventListener("abort", aborted);
        reject(
          new KernelError({
            code: "ERR_CONNECTION_LOST",
            message: `no message from the kernel for ${timeoutMs} ms; the connection is lost`,
            outcome: "unknown_outcome",
          }),
        );
      }, timeoutMs);
      const aborted = (): void => {
        this.#waiting = undefined;
        clearTimeout(timer);
        reject(
          new KernelError({
            code: "ERR_ABORTED",
            message: "the follow was aborted",
            outcome: "not_sent",
          }),
        );
      };
      if (signal.aborted) {
        aborted();
        return;
      }
      signal.addEventListener("abort", aborted, { once: true });
      this.#waiting = finish;
    });
  }
}

function settled(item: Item): Promise<LiveMessage> {
  if ("error" in item) return Promise.reject(item.error);
  return Promise.resolve(item.message);
}

/** A source whose subscriptions are connections opened by `open`. */
export function liveSource(open: OpenWire, runId: string, options: LiveOptions): EventSource {
  return {
    async subscribe(afterSeq, signal) {
      const mailbox = new Mailbox();
      let opened: Wire | undefined;
      const notify = (method: string, params: JsonValue): void => {
        const message = messageOf(method, params);
        if (message === "invalid") {
          mailbox.fail(
            new KernelError({
              code: "ERR_PROTOCOL",
              message: `the kernel sent a ${method} notification that does not have its contract type`,
              outcome: "unknown_outcome",
            }),
          );
          opened?.close();
        } else if (message !== undefined) {
          mailbox.put(message);
        }
      };
      const wire = await open(notify);
      opened = wire;
      wire.onClose((code) => {
        const error = endedBy(code);
        if (code === "ERR_STALE_LEASE") options.onStale(error);
        mailbox.fail(error);
      });
      try {
        const answer = await wire.request(
          "run.events",
          { run_id: runId, after_seq: afterSeq, follow: true },
          {
            deadlineMs: options.deadlineMs,
            signal,
            repeat: "same_key",
            decode: (value) => METHODS["run.events"].result(value, ""),
          },
        );
        const first: LiveMessage[] = [];
        if (answer.reset !== undefined) {
          const { cursor, snapshot } = answer.reset;
          first.push({ kind: "reset", reset: { run_id: runId, cursor, snapshot } });
        }
        for (const event of answer.events) first.push({ kind: "event", event });
        if (answer.reset === undefined && answer.events.length === 0) {
          // Nothing after the cursor. The kernel sends no message for a run that has ended, so ask whether it has.
          const run = await wire.request(
            "run.get",
            { run_id: runId },
            {
              deadlineMs: options.deadlineMs,
              signal,
              repeat: "same_key",
              decode: (value) => METHODS["run.get"].result(value, ""),
            },
          );
          if (endedAt(run, afterSeq)) first.push({ kind: "ended" });
        }
        mailbox.begin(first);
      } catch (error) {
        wire.close();
        if (error instanceof KernelError && error.code === "ERR_STALE_LEASE")
          options.onStale(error);
        throw error;
      }
      return {
        async next(waitSignal) {
          try {
            return await mailbox.take(options.keepAliveMs, waitSignal);
          } catch (error) {
            wire.close();
            throw error;
          }
        },
        async read(after, readSignal) {
          const page = await wire.request(
            "run.events",
            { run_id: runId, after_seq: after, limit: PAGE },
            {
              deadlineMs: options.deadlineMs,
              signal: readSignal,
              repeat: "same_key",
              decode: (value) => METHODS["run.events"].result(value, ""),
            },
          );
          return page.events;
        },
        close: () => wire.close(),
      } satisfies Subscription;
    },
  };
}
