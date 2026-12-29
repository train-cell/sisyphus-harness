/**
 * The TypeScript client of the kernel (plan H1, Appendix B and C; decision 0002). It opens the socket, makes the
 * handshake, and sends typed calls. Every call is checked before it is sent and its answer before it is returned.
 * A call is sent again only when it repeats: a write with a command ID or a key is sent again with the same ID after a
 * lost connection, until the call's deadline. Reads, not_safe writes and every kernel answer are never repeated by the
 * client; only a connection that found no place at the kernel is asked for again. `follow` reconnects for itself, as it reads.
 */
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { ContractTypes } from "../contracts.generated.ts";
import { ContractError } from "../errors.ts";
import { type JsonValue, parseStrict } from "../reader.ts";
import { validate } from "../validate.ts";
import { PROTOCOL_VERSION } from "../version.ts";
import { contract } from "./checks.ts";
import { KernelError, kernelErrorFor } from "./errors.ts";
import { type FollowOptions, followEvents, type RunEvent } from "./follow.ts";
import { KEEPALIVE_LOST_MS, liveSource } from "./live.ts";
import { METHODS, type MethodName, type ParamsOf, type ResultOf } from "./methods.ts";
import type { Repeat } from "./table/shape.ts";
import { readToken, type Token, type TokenName } from "./token.ts";
import { assertSocketPath, type RequestOptions, Wire } from "./wire.ts";

export const CLIENT_NAME = "harness-protocol-ts";
export const CLIENT_VERSION = "0.1.0";
/** The capabilities this client needs. The kernel ignores names it does not know. */
const CAPABILITIES = ["kernel", "run", "store"];
export const DEFAULT_CONNECT_DEADLINE_MS = 5_000;
export const DEFAULT_CALL_DEADLINE_MS = 10_000;
/** So many tokens of a file are tried for one connection. A kernel that starts more often than that has another problem. */
const TOKEN_ATTEMPTS = 5;
/** The pauses of a client that finds no place at the kernel: the first one, and the longest one. */
const [FIRST_PAUSE_MS, LONGEST_PAUSE_MS] = [20, 250];
/** So many connections of one client may be lost before the kernel has said a word to it. */
const MOST_LOST = 3;
/** So often in a row the system may refuse one client before the kernel counts as gone. Together the pauses are less than half a second. */
const MOST_REFUSED = 5;
/** What the system says when its queue is full: the same as for a socket that nobody has, and on Linux a word of its own. */
const REFUSALS: ReadonlySet<string> = new Set(["ECONNREFUSED", "EAGAIN"]);
/** A blob is read in ranges of this size; its hexadecimal form stays far below the 4 MiB line limit. */
export const BLOB_RANGE_BYTES = 1 << 20;

/** Who the connection speaks for. `anonymous` may only call kernel.ping, kernel.version and kernel.handshake. */
export type Principal = "owner" | "system" | "anonymous";

const TOKEN_FILE: Record<Exclude<Principal, "anonymous">, TokenName> = {
  owner: "owner.token",
  system: "system.token",
};

export interface ConnectOptions {
  readonly appHome: string;
  readonly as: Principal;
  readonly deadlineMs?: number;
}

export interface ConnectWithOptions {
  readonly socketPath: string;
  readonly token: Token | null;
  readonly deadlineMs?: number;
}

export interface CallOptions {
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
  /**
   * Reads an answer of more than 4 MiB from its blob. The kernel names the blob in ERR_REPLY_TOO_LARGE; the blob
   * belongs to this project, and its bytes are the whole answer.
   */
  readonly resolveLargeAnswer?: { readonly projectId: string };
}

type Handshake = ContractTypes["HandshakeReply"];
const handshakeCheck = contract("HandshakeReply");
type Notify = (method: string, params: JsonValue) => void;
type Open = (notify: Notify, mostRefused?: number) => Promise<{ wire: Wire; handshake: Handshake }>;

/**
 * Opens a connection. A kernel with as many clients as it takes refuses one more before it reads a word of it. A run holds nine as
 * long as it works, so a few dozen runs are enough for that. So the client asks again until its time for connecting is over. The
 * pauses grow and are never the same for two clients, so those that wait do not all come at once.
 *
 * The kernel closes as soon as it has refused. A client that writes its first line only after that hears of the end alone, because Node throws
 * away what was not read when a write breaks. A handshake does nothing that counts, so it is made again after such an end too: a few times, or
 * as long as it waits when the kernel has said before that it is full.
 *
 * When many come in one moment the system refuses the ones for whom its queue has no place (128 on a Mac), with the same word as for a socket
 * that a killed kernel has left behind. So the first connection of a client tries `mostRefused` times more after such a refusal. A socket that is
 * not there is told at once, and so is a refusal after a lost connection: then the kernel has most likely died, and a call has only its own time.
 */
async function openHandshaken(
  socketPath: string,
  token: Token | null,
  deadlineMs: number,
  notify: Notify,
  mostRefused: number,
): Promise<{ wire: Wire; handshake: Handshake }> {
  const until = performance.now() + deadlineMs;
  let lost = 0;
  let refused = 0;
  let refusal: KernelError | undefined;
  for (let longest = FIRST_PAUSE_MS; ; longest = Math.min(2 * longest, LONGEST_PAUSE_MS)) {
    try {
      return await openOnce(socketPath, token, Math.max(1, until - performance.now()), notify);
    } catch (error) {
      const pause = longest * (0.5 + Math.random() / 2);
      if (!(error instanceof KernelError)) throw error;
      if (error.code === "ERR_TOO_MANY_CLIENTS") refusal = error;
      const isLost = error.code === "ERR_CONNECTION_LOST";
      if (isLost) lost += 1;
      const isRefused = REFUSALS.has(String(error.details.errno));
      // Any other answer comes from a kernel that lives.
      refused = isRefused ? refused + 1 : 0;
      const mayGoOn =
        error === refusal ||
        (isLost && (refusal !== undefined || lost <= MOST_LOST)) ||
        (isRefused && refused <= mostRefused);
      const isOver = error.code === "ERR_DEADLINE" || performance.now() + pause >= until;
      // The time can end in the middle of a try, or with one whose words are lost. The reason is then what the kernel has said before.
      if (isOver && (isLost || error.code === "ERR_DEADLINE")) throw refusal ?? error;
      if (!mayGoOn || isOver) throw error;
      await sleep(pause);
    }
  }
}

/** Opens a socket and makes the handshake. A protocol major that is not ours is refused before any call. */
async function openOnce(
  socketPath: string,
  token: Token | null,
  deadlineMs: number,
  notify: Notify,
): Promise<{ wire: Wire; handshake: Handshake }> {
  const wire = await Wire.open(socketPath, deadlineMs, notify);
  try {
    const params: JsonValue = {
      protocol: { major: PROTOCOL_VERSION.major, minor: PROTOCOL_VERSION.minor },
      client_name: CLIENT_NAME,
      client_version: CLIENT_VERSION,
      capabilities: CAPABILITIES,
      ...(token === null ? {} : { session_token: token.reveal() }),
    };
    const handshake = await wire.request("kernel.handshake", params, {
      deadlineMs,
      repeat: "same_key",
      decode: (value) => handshakeCheck(value, ""),
    });
    if (handshake.protocol.major !== PROTOCOL_VERSION.major) {
      throw new KernelError({
        code: "ERR_PROTOCOL_VERSION",
        message: `this client speaks protocol ${PROTOCOL_VERSION.major}, the kernel speaks ${handshake.protocol.major}`,
        outcome: "answered",
        details: { client_major: PROTOCOL_VERSION.major, server_major: handshake.protocol.major },
      });
    }
    return { wire, handshake };
  } catch (error) {
    wire.close();
    throw error;
  }
}

/**
 * Connects with the token in a file. A kernel makes new tokens at every start, so one that started after the file was read
 * refuses the old token. Then the file has another one, and the client connects with that. The refused token is not tried again.
 */
async function openWithFile(
  appHome: string,
  name: TokenName,
  socketPath: string,
  deadlineMs: number,
  notify: Notify,
  mostRefused: number,
): Promise<{ wire: Wire; handshake: Handshake }> {
  const until = Date.now() + deadlineMs;
  let token = await readToken(appHome, name);
  for (let attempt = 1; ; attempt += 1) {
    try {
      const left = Math.max(1, until - Date.now());
      return await openHandshaken(socketPath, token, left, notify, mostRefused);
    } catch (error) {
      const isRefused = error instanceof KernelError && error.code === "ERR_UNAUTHENTICATED";
      if (!isRefused || attempt === TOKEN_ATTEMPTS) throw error;
      const now = await readToken(appHome, name);
      if (now.reveal() === token.reveal()) throw error;
      token = now;
    }
  }
}

export class KernelClient {
  #wire: Wire;
  #handshake: Handshake;
  readonly #open: Open;
  readonly #subscribers = new Map<string, Set<(params: JsonValue) => void>>();
  /** The connections of the follows. They end with the client. */
  readonly #follows = new Set<Wire>();
  #userClosed = false;
  /** Sets the token that the next connection presents. Only a client that connected with a token has one (`renewToken`). */
  #swapToken: ((token: Token) => void) | undefined = undefined;
  /** A token was renewed, and the open connection still presents the old one. */
  #renewed = false;
  /** Calls that are on the open connection now. */
  #pending = 0;
  #reconnecting: Promise<void> | undefined = undefined;
  /** Set when a call or a follow got ERR_STALE_LEASE: the client stops and never connects again by itself. */
  #stale: KernelError | undefined;

  private constructor(open: Open, first: { wire: Wire; handshake: Handshake }) {
    this.#open = open;
    this.#wire = first.wire;
    this.#handshake = first.handshake;
  }

  /** Connects as the owner, the system or anonymously. The token file is read again for each connection. */
  static async connect(options: ConnectOptions): Promise<KernelClient> {
    const socketPath = join(options.appHome, "run", "kernel.sock");
    assertSocketPath(socketPath);
    const deadlineMs = options.deadlineMs ?? DEFAULT_CONNECT_DEADLINE_MS;
    const { appHome, as } = options;
    const open: Open = (notify, mostRefused = 0) =>
      as === "anonymous"
        ? openHandshaken(socketPath, null, deadlineMs, notify, mostRefused)
        : openWithFile(appHome, TOKEN_FILE[as], socketPath, deadlineMs, notify, mostRefused);
    let client: KernelClient | undefined;
    const first = await open((method, params) => {
      if (client !== undefined) client.#dispatch(method, params);
    }, MOST_REFUSED);
    client = new KernelClient(open, first);
    return client;
  }

  /** Connects with a token that the caller holds: a token value or a run token. */
  static async connectWith(options: ConnectWithOptions): Promise<KernelClient> {
    assertSocketPath(options.socketPath);
    const deadlineMs = options.deadlineMs ?? DEFAULT_CONNECT_DEADLINE_MS;
    let token = options.token;
    const open: Open = (notify, mostRefused = 0) =>
      openHandshaken(options.socketPath, token, deadlineMs, notify, mostRefused);
    let client: KernelClient | undefined;
    const first = await open((method, params) => {
      if (client !== undefined) client.#dispatch(method, params);
    }, MOST_REFUSED);
    client = new KernelClient(open, first);
    client.#swapToken = (next) => {
      token = next;
    };
    return client;
  }

  /**
   * Makes the next connection present another token. The open connection is let go by the next call that finds no other call on
   * it, and that call connects again with the new token; a follow connects again with it when its connection ends. A run renews
   * its token this way before the old one ends (plan §7.6, M1.8), so no call in flight is cut off.
   */
  renewToken(token: Token): void {
    if (this.#swapToken === undefined) {
      throw new KernelError({
        code: "ERR_DENIED",
        message: "only a client that connected with a token can take another one",
        outcome: "not_sent",
      });
    }
    this.#refuseIfStopped();
    this.#swapToken(token);
    this.#renewed = true;
  }

  get serverVersion(): string {
    return this.#handshake.server_version;
  }

  get instanceId(): string {
    return this.#handshake.instance_id;
  }

  get capabilities(): readonly string[] {
    return this.#handshake.capabilities;
  }

  get closed(): boolean {
    return this.#userClosed || this.#wire.closed || this.#stale !== undefined;
  }

  /** Ends the connections. Open calls fail with unknown_outcome; follows and later calls get ERR_CLOSED. */
  close(): void {
    this.#userClosed = true;
    this.#wire.close();
    for (const wire of this.#follows) wire.close();
    this.#follows.clear();
  }

  /** Calls a method of the table. Parameters are checked first; the answer is checked before it is returned. */
  async call<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    options: CallOptions = {},
  ): Promise<ResultOf<M>> {
    this.#refuseIfStopped();
    const spec = METHODS[method];
    // A write that takes a command ID gets one per logical command when the caller gives none. The checked parameters
    // keep it, so every attempt of this call sends the same command with the same ID.
    const given = params as { readonly command_id?: string };
    const withId =
      spec.repeat === "command_id" && given.command_id === undefined
        ? { ...params, command_id: randomUUID() }
        : params;
    let checked: JsonValue;
    try {
      checked = spec.params(withId, "") as unknown as JsonValue;
    } catch (error) {
      throw parameterError(error);
    }
    const budgetMs = options.deadlineMs ?? spec.deadlineMs ?? DEFAULT_CALL_DEADLINE_MS;
    const started = Date.now();
    const decode = (value: unknown): ResultOf<M> => spec.result(value, "") as ResultOf<M>;
    // Set once an attempt was lost after it may have reached the kernel: a later failure to send is then not the outcome.
    let mayHaveReached = false;
    // Why the last attempt could not connect. When the deadline cuts the next one off, this is still the reason.
    let notReached: KernelError | undefined;
    for (let attempt = 0; ; attempt += 1) {
      const remainingMs = Math.max(0, budgetMs - (Date.now() - started));
      try {
        return await this.#send(method, checked, {
          deadlineMs: remainingMs,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          repeat: spec.repeat,
          decode,
        });
      } catch (caught) {
        const cutOff =
          notReached !== undefined &&
          caught instanceof KernelError &&
          caught.code === "ERR_DEADLINE" &&
          caught.outcome === "not_sent";
        const error = cutOff ? notReached : caught;
        if (error instanceof KernelError && error.code === "ERR_STALE_LEASE") this.#stop(error);
        if (
          options.resolveLargeAnswer !== undefined &&
          error instanceof KernelError &&
          error.code === "ERR_REPLY_TOO_LARGE"
        ) {
          return this.#resolveLarge(method, error, options.resolveLargeAnswer.projectId);
        }
        if (cutOff || !repeatsAfter(spec.repeat, error, remainingMs, options.signal)) {
          throw mayHaveReached ? outcomeUnknown(error) : error;
        }
        if (error instanceof KernelError) {
          if (error.outcome === "unknown_outcome") mayHaveReached = true;
          if (error.outcome === "not_sent") notReached = error;
        }
        await pause(
          Math.min(remainingMs, BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 0),
        );
      }
    }
  }

  /** Sends one call on the open connection. After a lost connection, it opens a new one first. */
  async #send<T>(method: string, params: JsonValue, options: RequestOptions<T>): Promise<T> {
    this.#refuseIfStopped();
    const until = Date.now() + options.deadlineMs;
    // After a renewal the connection with the old token is let go when no call is on it, so no call is cut off by it.
    if (this.#renewed && this.#pending === 0) {
      this.#renewed = false;
      this.#wire.close();
    }
    if (this.#wire.closed) await within(this.#reconnect(), options.deadlineMs, options.signal);
    this.#pending += 1;
    try {
      return await this.#wire.request(method, params, {
        ...options,
        deadlineMs: until - Date.now(),
      });
    } finally {
      this.#pending -= 1;
    }
  }

  /** Opens a new connection after a lost one. Calls that wait for it share the one attempt. */
  #reconnect(): Promise<void> {
    this.#reconnecting ??= this.#reopen().finally(() => {
      this.#reconnecting = undefined;
    });
    return this.#reconnecting;
  }

  async #reopen(): Promise<void> {
    const opened = await this.#open((method, params) => this.#dispatch(method, params));
    if (this.#userClosed || this.#stale !== undefined) {
      opened.wire.close();
      this.#refuseIfStopped();
    }
    this.#wire = opened.wire;
    this.#handshake = opened.handshake;
  }

  /** Subscribes to the notifications of one method. Returns the function that ends the subscription. */
  onNotification(method: string, handler: (params: JsonValue) => void): () => void {
    const set = this.#subscribers.get(method) ?? new Set<(params: JsonValue) => void>();
    set.add(handler);
    this.#subscribers.set(method, set);
    return () => {
      set.delete(handler);
    };
  }

  /**
   * The events of a run after `fromSeq`, in order, until the signal ends or the run has ended and its last event was
   * given. The events come as notifications of a connection of the follow's own, after the catch-up answer. A follow
   * reconnects after a lost connection; it never does after ERR_STALE_LEASE, or after `close` (ERR_CLOSED).
   */
  follow(
    runId: string,
    fromSeq: number,
    options: FollowOptions = {},
  ): AsyncGenerator<RunEvent, void, undefined> {
    const source = liveSource(
      async (notify) => {
        this.#refuseIfStopped();
        const { wire } = await this.#open(notify);
        if (this.#userClosed || this.#stale !== undefined) {
          wire.close();
          this.#refuseIfStopped();
        }
        this.#follows.add(wire);
        wire.onClose(() => this.#follows.delete(wire));
        return wire;
      },
      runId,
      {
        keepAliveMs: options.keepAliveMs ?? KEEPALIVE_LOST_MS,
        deadlineMs: DEFAULT_CALL_DEADLINE_MS,
        onStale: (error) => this.#stop(error),
      },
    );
    return followEvents(source, runId, fromSeq, options);
  }

  /** Refuses a call after close(), or after ERR_STALE_LEASE. Nothing is sent. */
  #refuseIfStopped(): void {
    if (this.#stale !== undefined) {
      throw new KernelError({
        code: "ERR_STALE_LEASE",
        message: "this client stopped after ERR_STALE_LEASE; connect again",
        outcome: "not_sent",
      });
    }
    if (this.#userClosed) {
      throw new KernelError({
        code: "ERR_CLOSED",
        message: "the client was closed",
        outcome: "not_sent",
      });
    }
  }

  /** Stops the client after ERR_STALE_LEASE: its connection is closed and it never connects again by itself. */
  #stop(error: KernelError): void {
    this.#stale ??= error;
    this.#wire.close();
  }

  #dispatch(method: string, params: JsonValue): void {
    for (const handler of this.#subscribers.get(method) ?? []) handler(params);
  }

  async #resolveLarge<M extends MethodName>(
    method: M,
    failure: KernelError,
    projectId: string,
  ): Promise<ResultOf<M>> {
    const sha256 = String(failure.details.sha256 ?? "");
    const size = Number(failure.details.size ?? -1);
    const bytes = await this.#readBlob(sha256, size, projectId);
    let envelope: JsonValue;
    try {
      envelope = parseStrict(bytes.toString("utf8"), bytes.length);
    } catch {
      throw answerInvalid(method, "the stored answer is not strict JSON");
    }
    if (validate("RpcSuccess", envelope) !== null)
      throw answerInvalid(method, "the stored answer is not an answer");
    const result = (envelope as { result: unknown }).result;
    try {
      return METHODS[method].result(result, "") as ResultOf<M>;
    } catch (error) {
      throw answerInvalid(method, error instanceof ContractError ? error.code : "ERR_SCHEMA_TYPE");
    }
  }

  /** Reads a blob in ranges of at most 1 MiB and checks the whole against its digest. */
  async #readBlob(sha256: string, size: number, projectId: string): Promise<Buffer> {
    if (!/^[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size < 0) {
      throw new KernelError({
        code: "ERR_ANSWER_INVALID",
        message: "the failure names no usable blob",
        outcome: "answered",
      });
    }
    const parts: Buffer[] = [];
    for (let offset = 0; offset < size; offset += BLOB_RANGE_BYTES) {
      const length = Math.min(BLOB_RANGE_BYTES, size - offset);
      const range = await this.call("store.get_blob", {
        project_id: projectId,
        sha256,
        offset,
        length,
      });
      const data = Buffer.from(range.data_hex, "hex");
      if (
        range.sha256 !== sha256 ||
        range.total !== size ||
        range.offset !== offset ||
        data.length !== length
      ) {
        throw corruptBlob("a range does not match the range that was asked for");
      }
      parts.push(data);
    }
    const whole = Buffer.concat(parts);
    if (createHash("sha256").update(whole).digest("hex") !== sha256) {
      throw corruptBlob("the blob does not match its digest");
    }
    return whole;
  }
}

function parameterError(error: unknown): KernelError {
  if (!(error instanceof ContractError)) throw error;
  return new KernelError({
    code: error.code,
    message: `the parameters are refused: ${error.message}`,
    outcome: "not_sent",
    details: { path: error.path },
  });
}

function answerInvalid(method: string, reason: string): KernelError {
  return new KernelError({
    code: "ERR_ANSWER_INVALID",
    message: `the answer of ${method} does not have its contract type (${reason})`,
    outcome: "answered",
  });
}

function corruptBlob(reason: string): KernelError {
  return new KernelError({
    code: "ERR_BLOB_CORRUPT",
    message: `the blob could not be read back: ${reason}`,
    outcome: "answered",
  });
}

/** Connection failures before an answer: the call may have reached the kernel, or it never did. */
const LOST_CODES = new Set([
  "ERR_CONNECTION_LOST",
  "ERR_PROTOCOL",
  "ERR_CONNECT",
  "ERR_KERNEL_NOT_RUNNING",
]);

/** The waits between the attempts of a repeated call, in milliseconds. The last one repeats. */
const BACKOFF_MS = [25, 50, 100, 200, 400, 800];

/**
 * Whether a failed call is sent again. Only a write that repeats (command_id or same_key) is, and only after its
 * connection was lost before the kernel answered, while the call's deadline has time left. A kernel answer is never
 * repeated, typed conflicts included; a not_safe write (kernel.shutdown) never is.
 */
function repeatsAfter(
  repeat: Repeat,
  error: unknown,
  remainingMs: number,
  signal: AbortSignal | undefined,
): boolean {
  if (repeat !== "command_id" && repeat !== "same_key") return false;
  if (!(error instanceof KernelError) || !LOST_CODES.has(error.code)) return false;
  return remainingMs > 0 && signal?.aborted !== true;
}

/**
 * The error of a call that was sent before and then could not be sent again: the kernel may have acted on the first
 * attempt, so the outcome is unknown, whatever the last attempt said. The command may be sent again with its ID.
 */
function outcomeUnknown(error: unknown): unknown {
  if (!(error instanceof KernelError) || error.outcome !== "not_sent") return error;
  return kernelErrorFor({
    code: error.code,
    message: error.message,
    outcome: "unknown_outcome",
    retry: "safe",
    details: error.details,
  });
}

/** Waits for a new connection, but not past the deadline or the abort of the call. The attempt itself goes on. */
function within(
  attempt: Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (code: string, message: string) => (): void => {
      finish();
      reject(new KernelError({ code, message, outcome: "not_sent", retry: "safe" }));
    };
    const aborted = stop("ERR_ABORTED", "the call was aborted while the client connected again");
    const timer = setTimeout(
      stop("ERR_DEADLINE", `the connection was not made again within ${ms} ms`),
      ms,
    );
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
    };
    signal?.addEventListener("abort", aborted, { once: true });
    attempt.then(resolve, reject).finally(finish);
  });
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
