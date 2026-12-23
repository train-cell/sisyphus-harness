/**
 * The TypeScript client of the kernel (plan H1, Appendix B and C; decision 0002). It opens the socket, makes the
 * handshake, and sends typed calls. Every call is checked before it is sent and its answer before it is returned.
 * The client never repeats a call by itself; it reconnects only for `follow`, which reads.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";

import type { ContractTypes } from "../contracts.generated.ts";
import { ContractError } from "../errors.ts";
import { type JsonValue, parseStrict } from "../reader.ts";
import { validate } from "../validate.ts";
import { PROTOCOL_VERSION } from "../version.ts";
import { contract } from "./checks.ts";
import { KernelError } from "./errors.ts";
import {
  type EventSource,
  type FollowOptions,
  followEvents,
  pollSource,
  type RunEvent,
} from "./follow.ts";
import { METHODS, type MethodName, type ParamsOf, type ResultOf } from "./methods.ts";
import { readToken, type Token, type TokenName } from "./token.ts";
import { assertSocketPath, Wire } from "./wire.ts";

export const CLIENT_NAME = "harness-protocol-ts";
export const CLIENT_VERSION = "0.1.0";
/** The capabilities this client needs. The kernel ignores names it does not know. */
const CAPABILITIES = ["kernel", "run", "store"];
export const DEFAULT_CONNECT_DEADLINE_MS = 5_000;
export const DEFAULT_CALL_DEADLINE_MS = 10_000;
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

/** Opens a socket and makes the handshake. A protocol major that is not ours is refused before any call. */
async function openHandshaken(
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
      writes: false,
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

export class KernelClient {
  #wire: Wire;
  #handshake: Handshake;
  readonly #open: () => Promise<{ wire: Wire; handshake: Handshake }>;
  readonly #subscribers = new Map<string, Set<(params: JsonValue) => void>>();
  #userClosed = false;

  private constructor(
    open: () => Promise<{ wire: Wire; handshake: Handshake }>,
    first: { wire: Wire; handshake: Handshake },
  ) {
    this.#open = open;
    this.#wire = first.wire;
    this.#handshake = first.handshake;
  }

  /** Connects as the owner, the system or anonymously. The token file is read again at every reconnect. */
  static async connect(options: ConnectOptions): Promise<KernelClient> {
    const socketPath = join(options.appHome, "run", "kernel.sock");
    assertSocketPath(socketPath);
    const deadlineMs = options.deadlineMs ?? DEFAULT_CONNECT_DEADLINE_MS;
    let client: KernelClient | undefined;
    const notify: Notify = (method, params) => {
      if (client !== undefined) client.#dispatch(method, params);
    };
    const open = async (): Promise<{ wire: Wire; handshake: Handshake }> => {
      const token =
        options.as === "anonymous"
          ? null
          : await readToken(options.appHome, TOKEN_FILE[options.as]);
      return openHandshaken(socketPath, token, deadlineMs, notify);
    };
    client = new KernelClient(open, await open());
    return client;
  }

  /** Connects with a token that the caller holds. A reconnect uses the same token. */
  static async connectWith(options: ConnectWithOptions): Promise<KernelClient> {
    assertSocketPath(options.socketPath);
    const deadlineMs = options.deadlineMs ?? DEFAULT_CONNECT_DEADLINE_MS;
    let client: KernelClient | undefined;
    const notify: Notify = (method, params) => {
      if (client !== undefined) client.#dispatch(method, params);
    };
    const open = (): Promise<{ wire: Wire; handshake: Handshake }> =>
      openHandshaken(options.socketPath, options.token, deadlineMs, notify);
    client = new KernelClient(open, await open());
    return client;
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
    return this.#userClosed || this.#wire.closed;
  }

  /** Ends the connection. Open calls fail with unknown_outcome; later calls are refused. */
  close(): void {
    this.#userClosed = true;
    this.#wire.close();
  }

  /** Calls a method of the table. Parameters are checked first; the answer is checked before it is returned. */
  async call<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    options: CallOptions = {},
  ): Promise<ResultOf<M>> {
    const spec = METHODS[method];
    let checked: JsonValue;
    try {
      checked = spec.params(params, "") as unknown as JsonValue;
    } catch (error) {
      throw parameterError(error);
    }
    try {
      return await this.#wire.request(method, checked, {
        deadlineMs: options.deadlineMs ?? DEFAULT_CALL_DEADLINE_MS,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        writes: spec.writes,
        decode: (value) => spec.result(value, "") as ResultOf<M>,
      });
    } catch (error) {
      if (
        options.resolveLargeAnswer !== undefined &&
        error instanceof KernelError &&
        error.code === "ERR_REPLY_TOO_LARGE"
      ) {
        return this.#resolveLarge(method, error, options.resolveLargeAnswer.projectId);
      }
      throw error;
    }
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
   * The events of a run after `fromSeq`, in order, until the signal ends. It reconnects after a lost connection and
   * raises FollowResetError when an event is missing.
   */
  follow(
    runId: string,
    fromSeq: number,
    options: FollowOptions = {},
  ): AsyncGenerator<RunEvent, void, undefined> {
    const pollMs = options.pollMs ?? 250;
    const source: EventSource = pollSource(
      (afterSeq, signal) =>
        this.call(
          "run.events",
          { run_id: runId, after_seq: afterSeq, limit: 100 },
          { signal },
        ).then((answer) => answer.events),
      (signal) => this.#reconnect(signal),
      pollMs,
    );
    return followEvents(source, runId, fromSeq, options);
  }

  #dispatch(method: string, params: JsonValue): void {
    for (const handler of this.#subscribers.get(method) ?? []) handler(params);
  }

  /** Opens a new connection after the old one is gone. Refused after close(). */
  async #reconnect(signal: AbortSignal): Promise<void> {
    if (this.#userClosed) {
      throw new KernelError({
        code: "ERR_CLOSED",
        message: "the client was closed",
        outcome: "not_sent",
      });
    }
    if (signal.aborted) {
      throw new KernelError({
        code: "ERR_ABORTED",
        message: "the reconnect was aborted",
        outcome: "not_sent",
      });
    }
    const next = await this.#open();
    this.#wire.close();
    this.#wire = next.wire;
    this.#handshake = next.handshake;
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
        range.size !== size ||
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
