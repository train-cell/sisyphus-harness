/**
 * One connection to the kernel socket (decision 0002, "Socket protocol" and "Socket protocol"). It writes requests, matches
 * each answer to its request by ID, and enforces the deadline and the abort of every call. A call whose answer
 * never comes, or that the connection could not finish, fails with unknown_outcome: the kernel may have run it.
 *
 * Rules that the tests hold to: an answer for an ID that was never sent, a second answer for one ID, a line that is
 * not an answer or a notification, and a half line all close the connection and fail every open call. An answer
 * that comes after its deadline is dropped. A notification goes to the subscribers of its method.
 */
import { connect, type Socket } from "node:net";

import { ContractError } from "../errors.ts";
import { type JsonValue, parseStrict } from "../reader.ts";
import { validate } from "../validate.ts";
import { KernelError, kernelErrorFor, type Retry } from "./errors.ts";
import { LineSplitter, MAX_LINE_BYTES } from "./framing.ts";
import type { Repeat } from "./table/shape.ts";

/** A socket path is at most 103 bytes; the system needs one byte more for its terminating zero. */
export const SOCKET_PATH_LIMIT = 103;

/** Refuses a socket path that the system cannot hold, before anything is opened or started. */
export function assertSocketPath(socketPath: string): void {
  const length = Buffer.byteLength(socketPath);
  if (length > SOCKET_PATH_LIMIT) {
    throw new KernelError({
      code: "ERR_SOCKET_PATH",
      message: `the socket path is ${length} bytes; the system allows ${SOCKET_PATH_LIMIT}. Use a shorter app home`,
      outcome: "not_sent",
      details: { length, limit: SOCKET_PATH_LIMIT },
    });
  }
}

const ENTRY_LIMIT = 4096;

type Outcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: KernelError };

interface Entry {
  readonly method: string;
  readonly repeat: Repeat;
  /** pending: waiting for its answer. abandoned: its deadline or abort passed. answered: finished, or late. */
  state: "pending" | "abandoned" | "answered";
  readonly finish: (outcome: Outcome) => void;
  timer?: ReturnType<typeof setTimeout>;
  detach?: () => void;
}

export interface RequestOptions<T> {
  readonly deadlineMs: number;
  readonly signal?: AbortSignal;
  readonly repeat: Repeat;
  /** Checks the answer. A ContractError from it becomes ERR_ANSWER_INVALID. */
  readonly decode: (value: unknown) => T;
}

interface Envelope {
  readonly id?: string | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data: { readonly code: string; readonly retry: Retry; readonly details?: JsonValue };
  };
  readonly method?: string;
  readonly params?: JsonValue;
}

/** Makes a KernelError for a failure of the connection, without the request's content. */
function lost(
  code: string,
  message: string,
  repeat: Repeat,
  details: Record<string, JsonValue> = {},
): KernelError {
  return new KernelError({
    code,
    message,
    outcome: "unknown_outcome",
    // A call that repeats as not_safe may have changed something; the client never repeats it by itself.
    retry: repeat === "not_safe" ? "never" : "safe",
    details,
  });
}

export class Wire {
  readonly #socket: Socket;
  readonly #splitter = new LineSplitter();
  readonly #entries = new Map<string, Entry>();
  readonly #onNotify: (method: string, params: JsonValue) => void;
  #next = 1;
  #closed = false;
  /** The code that a call made after the connection ended gets. */
  #closedCode = "ERR_CLOSED";
  readonly #closeListeners: Array<(code: string) => void> = [];

  private constructor(socket: Socket, onNotify: (method: string, params: JsonValue) => void) {
    this.#socket = socket;
    this.#onNotify = onNotify;
    socket.on("data", (chunk: Buffer) => this.#onData(chunk));
    socket.on("end", () => this.#onEnd());
    socket.on("close", () =>
      this.#failAll(
        failing("ERR_CONNECTION_LOST", "the connection to the kernel was lost"),
        "ERR_CONNECTION_LOST",
      ),
    );
    socket.on("error", () =>
      this.#failAll(
        failing("ERR_CONNECTION_LOST", "the connection to the kernel was lost"),
        "ERR_CONNECTION_LOST",
      ),
    );
  }

  /** Connects to the socket. A socket that nothing listens on is ERR_KERNEL_NOT_RUNNING, which means: not sent. */
  static open(
    socketPath: string,
    deadlineMs: number,
    onNotify: (method: string, params: JsonValue) => void,
  ): Promise<Wire> {
    try {
      assertSocketPath(socketPath);
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<Wire>((resolve, reject) => {
      const socket = connect({ path: socketPath });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(
          new KernelError({
            code: "ERR_DEADLINE",
            message: `the kernel did not accept the connection in ${deadlineMs} ms`,
            outcome: "not_sent",
            details: { waited_ms: deadlineMs },
          }),
        );
      }, deadlineMs);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve(new Wire(socket, onNotify));
      });
      socket.once("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        const notRunning = ["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(error.code ?? "");
        reject(
          new KernelError({
            code: notRunning ? "ERR_KERNEL_NOT_RUNNING" : "ERR_CONNECT",
            message: notRunning
              ? "no kernel answers on the socket"
              : "the socket could not be opened",
            outcome: "not_sent",
            retry: "safe",
            details: { errno: error.code ?? "unknown" },
          }),
        );
      });
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** The code the connection ended with; undefined while it is open. */
  get closeCode(): string | undefined {
    return this.#closed ? this.#closedCode : undefined;
  }

  /** Calls `listener` with the code once, when the connection ends. A subscriber that has no open call hears it here. */
  onClose(listener: (code: string) => void): void {
    this.#closeListeners.push(listener);
  }

  /** Sends one request and resolves with its checked answer. */
  request<T>(method: string, params: JsonValue, options: RequestOptions<T>): Promise<T> {
    if (this.#closed) return Promise.reject(notSent(this.#closedCode, "the connection is closed"));
    if (options.signal?.aborted === true)
      return Promise.reject(notSent("ERR_ABORTED", "the call was aborted before it was sent"));
    const id = `c${this.#next}`;
    this.#next += 1;
    const line = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
    if (Buffer.byteLength(line) - 1 > MAX_LINE_BYTES) {
      return Promise.reject(
        new KernelError({
          code: "ERR_LINE_TOO_LARGE",
          message: "the request is larger than 4 MiB and was not sent",
          outcome: "not_sent",
          details: { limit_bytes: MAX_LINE_BYTES },
        }),
      );
    }
    return new Promise<T>((resolve, reject) => {
      const entry: Entry = {
        method,
        repeat: options.repeat,
        state: "pending",
        finish: (outcome) => {
          if (!outcome.ok) {
            reject(outcome.error);
            return;
          }
          try {
            resolve(options.decode(outcome.result));
          } catch (error) {
            reject(answerInvalid(method, error));
          }
        },
      };
      this.#remember(id, entry);
      entry.timer = setTimeout(() => {
        this.#abandon(id, () =>
          lost(
            "ERR_DEADLINE",
            `the kernel did not answer ${method} in ${options.deadlineMs} ms`,
            options.repeat,
            { waited_ms: options.deadlineMs },
          ),
        );
      }, options.deadlineMs);
      if (options.signal !== undefined) {
        const signal = options.signal;
        const onAbort = (): void => {
          this.#abandon(id, () =>
            lost("ERR_ABORTED", `the call ${method} was aborted`, options.repeat),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.detach = () => signal.removeEventListener("abort", onAbort);
      }
      this.#socket.write(line);
    });
  }

  /** Ends the connection. Every open call fails with unknown_outcome. */
  close(): void {
    this.#failAll(
      failing("ERR_CLOSED", "the client was closed while the call was open"),
      "ERR_CLOSED",
    );
    this.#socket.destroy();
  }

  #remember(id: string, entry: Entry): void {
    this.#entries.set(id, entry);
    if (this.#entries.size <= ENTRY_LIMIT) return;
    for (const [oldId, old] of this.#entries) {
      if (old.state !== "answered") continue;
      this.#entries.delete(oldId);
      if (this.#entries.size <= ENTRY_LIMIT / 2) break;
    }
  }

  #abandon(id: string, make: () => KernelError): void {
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.state !== "pending") return;
    entry.state = "abandoned";
    this.#settle(entry, { ok: false, error: make() });
  }

  #settle(entry: Entry, outcome: Outcome): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.detach?.();
    entry.finish(outcome);
  }

  #onData(chunk: Buffer): void {
    let lines: Buffer[];
    try {
      lines = this.#splitter.push(chunk);
    } catch (error) {
      this.#breakWith(error);
      return;
    }
    for (const line of lines) {
      if (this.#closed) return;
      this.#onLine(line.toString("utf8"));
    }
  }

  #onEnd(): void {
    try {
      this.#splitter.end();
    } catch (error) {
      this.#breakWith(error);
      return;
    }
    this.#failAll(
      failing("ERR_CONNECTION_LOST", "the kernel closed the connection"),
      "ERR_CONNECTION_LOST",
    );
  }

  #onLine(text: string): void {
    let message: JsonValue;
    try {
      message = parseStrict(text);
    } catch {
      this.#violation("the kernel sent a line that is not strict JSON");
      return;
    }
    const envelope = message as unknown as Envelope;
    if (validate("RpcNotification", message) === null) {
      this.#notify(envelope.method ?? "", envelope.params ?? {});
      return;
    }
    if (validate("RpcSuccess", message) === null) {
      this.#answer(String(envelope.id), { ok: true, result: envelope.result });
      return;
    }
    if (validate("RpcFailure", message) === null) {
      if (envelope.id === null || envelope.id === undefined) {
        // The kernel could not read our line; it closes the connection after this answer.
        const error = fromFailure(envelope.error);
        this.#failAll(failing(error.code, error.message, error.details), error.code);
        this.#socket.destroy();
        return;
      }
      this.#answer(String(envelope.id), { ok: false, error: fromFailure(envelope.error) });
      return;
    }
    this.#violation("the kernel sent a line that is neither an answer nor a notification");
  }

  #answer(id: string, outcome: Outcome): void {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      this.#violation("the kernel answered an id that this connection never sent");
      return;
    }
    if (entry.state === "answered") {
      this.#violation("the kernel answered one id twice");
      return;
    }
    const late = entry.state === "abandoned";
    entry.state = "answered";
    if (late) return;
    this.#settle(entry, outcome);
  }

  #notify(method: string, params: JsonValue): void {
    this.#onNotify(method, params);
  }

  #violation(reason: string): void {
    this.#failAll(
      failing("ERR_PROTOCOL", `the connection is closed: ${reason}`, { reason }),
      "ERR_PROTOCOL",
    );
    this.#socket.destroy();
  }

  #breakWith(error: unknown): void {
    const known =
      error instanceof KernelError
        ? error
        : new KernelError({
            code: "ERR_PROTOCOL",
            message: "the connection is closed",
            outcome: "unknown_outcome",
          });
    this.#failAll(failing(known.code, known.message, known.details), known.code);
    this.#socket.destroy();
  }

  /** Fails every open call with the error that `make` builds for it, and refuses later calls with `code`. */
  #failAll(make: (entry: Entry) => KernelError, code: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#closedCode = code;
    for (const entry of this.#entries.values()) {
      if (entry.state !== "pending") continue;
      entry.state = "abandoned";
      this.#settle(entry, { ok: false, error: make(entry) });
    }
    this.#entries.clear();
    for (const listener of this.#closeListeners) listener(code);
  }
}

function notSent(code: string, message: string): KernelError {
  return new KernelError({ code, message, outcome: "not_sent" });
}

function answerInvalid(method: string, error: unknown): KernelError {
  const contract = error instanceof ContractError ? error : undefined;
  return new KernelError({
    code: "ERR_ANSWER_INVALID",
    message: `the answer of ${method} does not have its contract type`,
    outcome: "answered",
    details: { contract_code: contract?.code ?? "ERR_SCHEMA_TYPE", path: contract?.path ?? "" },
  });
}

/** The kernel's own failure, with the code and retry class it gave. */
function fromFailure(error: Envelope["error"]): KernelError {
  return kernelErrorFor({
    code: error?.data.code ?? "ERR_INTERNAL",
    message: error?.message ?? "the kernel failed",
    outcome: "answered",
    retry: error?.data.retry ?? "never",
    details: (error?.data.details as Record<string, JsonValue> | undefined) ?? {},
    rpcCode: error?.code ?? null,
  });
}

/** The error that each open call gets when the connection fails for `code`. Retry follows the call. */
function failing(
  code: string,
  message: string,
  details: Record<string, JsonValue> = {},
): (entry: Entry) => KernelError {
  return (entry) => lost(code, message, entry.repeat, details);
}
