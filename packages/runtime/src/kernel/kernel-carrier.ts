/**
 * Requests to a provider through the kernel, which has the key and the only way out to it (decision 0002, "Asking a provider"). This
 * process gives a path and a body and gets the answer piece by piece. Each request has a connection of its own, because a connection
 * that waits for the next piece can carry nothing else.
 */
import { join } from "node:path";
import {
  type JsonValue,
  KernelClient,
  type MethodResults,
  parseStrict,
  Token,
} from "@harness/protocol";
import { codeOf, messageOf, RuntimeError } from "../errors.ts";
import type { Carried, Carrier } from "../providers/transport.ts";
import type { RunGrant } from "./kernel-store.ts";

type Piece = MethodResults["provider.read_answer"];

const WAIT_MS = 20_000;
/** Longer than the kernel waits, so only a kernel that hangs reaches it. */
const DEADLINE_MS = WAIT_MS + 20_000;
/** The same request may work a moment later. Every other code is a refusal, and nothing was sent. */
const PASSING: ReadonlySet<string> = new Set([
  "ERR_CONNECT",
  "ERR_CONNECTION_LOST",
  "ERR_DEADLINE",
  "ERR_KERNEL_NOT_RUNNING",
  // A kernel that began anew between the reservation and the request. The repeat takes a new one.
  "ERR_NOT_RESERVED",
  "ERR_PAUSED",
  "ERR_PROVIDER_CONNECTION",
  "ERR_TOO_MANY_CLIENTS",
]);
/** These have no body, and a `Response` refuses one. */
const WITHOUT_BODY = [204, 205, 304];

export interface CarrierOptions {
  readonly appHome: string;
  readonly grant: RunGrant;
  readonly providerId: string;
}

export function kernelCarrier(options: CarrierOptions): Carrier {
  return async (request) => {
    request.signal?.throwIfAborted();
    const carried = new CarriedRequest(options);
    try {
      return await carried.begin(request);
    } catch (error) {
      carried.close();
      request.signal?.throwIfAborted();
      throw failureOf(codeOf(error), messageOf(error));
    }
  };
}

/** A failure on the way is an ordinary error, so the rules for a repeat hold. A refusal stops the run with its reason. */
function failureOf(code: string, message: string): Error {
  return PASSING.has(code) ? new Error(message) : new RuntimeError(code, message);
}

class CarriedRequest {
  readonly #options: CarrierOptions;
  readonly #run_id: string;
  #client: KernelClient | null = null;
  #requestId: string | null = null;
  #failure: RuntimeError | null = null;
  #signal: AbortSignal | undefined;
  readonly #abort = () => this.#stop();

  constructor(options: CarrierOptions) {
    this.#options = options;
    this.#run_id = options.grant.run.run_id;
  }

  async begin({ path, body, chargeId, signal }: Carried): Promise<Response> {
    this.#client = await this.#connect();
    const asked = await this.#client.call("provider.open_request", {
      run_id: this.#run_id,
      entry_id: chargeId,
      provider: this.#options.providerId,
      path,
      ...(body === null ? {} : { body: parseStrict(body) as JsonValue }),
    });
    this.#requestId = asked.request_id;
    this.#signal = signal;
    signal?.addEventListener("abort", this.#abort, { once: true });
    if (signal?.aborted) this.#stop();
    let first = await this.#next();
    while (first.status === null) first = await this.#next();
    const headers = first.headers.map(({ name, value }): [string, string] => [name, value]);
    const { status } = first;
    if (WITHOUT_BODY.includes(status)) {
      this.close();
      return new Response(null, { status, headers });
    }
    return new Response(this.#body(first), { status, headers });
  }

  /**
   * The next part. An answer that broke off is an error, and so is one that was refused. What came before the break is given first: when this
   * process asks late, the kernel has both of them at once.
   */
  async #next(): Promise<Piece> {
    if (this.#failure !== null) throw this.#failure;
    if (this.#client === null || this.#requestId === null) throw new TypeError("nothing was asked");
    const piece = await this.#client.call(
      "provider.read_answer",
      { run_id: this.#run_id, request_id: this.#requestId, wait_ms: WAIT_MS },
      { deadlineMs: DEADLINE_MS },
    );
    if (piece.failed !== null) {
      this.#failure = new RuntimeError(piece.failed.code, piece.failed.message);
      if (piece.status === null) throw this.#failure;
      return { ...piece, has_ended: false };
    }
    if (piece.has_ended && piece.status === null)
      throw new RuntimeError("ERR_PROVIDER_CONNECTION", "there was no answer");
    return piece;
  }

  #body(first: Piece): ReadableStream<Uint8Array> {
    let piece: Piece | null = first;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          for (;;) {
            const now: Piece = piece ?? (await this.#next());
            piece = null;
            if (now.data_base64 !== "") controller.enqueue(Buffer.from(now.data_base64, "base64"));
            if (now.has_ended) {
              this.close();
              controller.close();
              return;
            }
            if (now.data_base64 !== "") return;
          }
        } catch (error) {
          this.close();
          controller.error(
            this.#signal?.aborted
              ? this.#signal.reason
              : failureOf(codeOf(error), messageOf(error)),
          );
        }
      },
      cancel: () => this.#stop(),
    });
  }

  /** Tells the kernel over a connection of its own: the other one may wait for the next piece. */
  #stop(): void {
    const request_id = this.#requestId;
    if (request_id === null) return;
    const stopping = async () => {
      const client = await this.#connect();
      try {
        await client.call("provider.read_answer", { run_id: this.#run_id, request_id, stop: true });
      } finally {
        client.close();
      }
    };
    stopping()
      // intentionally ignored: the kernel ends a request itself when its run ends or when nobody asks for it
      .catch(() => undefined)
      .finally(() => this.close());
  }

  async #connect(): Promise<KernelClient> {
    const { appHome, grant } = this.#options;
    return KernelClient.connectWith({
      socketPath: join(appHome, "run", "kernel.sock"),
      token: new Token(grant.run_token),
    });
  }

  close(): void {
    this.#signal?.removeEventListener("abort", this.#abort);
    this.#client?.close();
  }
}
