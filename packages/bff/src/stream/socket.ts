/**
 * The WebSocket `/ws/v1/stream` (plan Appendix C): several runs over one connection, with the messages of the event stream. It only
 * shows. There is no message that decides, begins or stops anything, so taking a message in never means a yes.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { parseStrict } from "@harness/protocol";
import { type WebSocket, WebSocketServer } from "ws";
import type { Cleaner } from "../clean.ts";
import { ApiError, apiErrorOf, badRequest, failureOf } from "../errors.ts";
import { type Address, check } from "../guard.ts";
import { runFor } from "../kernel.ts";
import { stillPaired } from "../paired.ts";
import { failureForPhone } from "../phone-view.ts";
import type { Session, SessionKind, Sessions } from "../sessions.ts";
import {
  API_VERSION,
  type PhoneMessage,
  type SocketMessage,
  type SocketRequest,
  STREAM_PROTOCOL,
  TICKET_PREFIX,
} from "../wire.ts";
import { followAs } from "./clean.ts";
import type { FollowRequest } from "./follow.ts";
import type { Places } from "./places.ts";
import { ALIVE_MS } from "./sse.ts";

const MOST_BYTES = 4_096;
/** So much may wait in the connection before the next message is asked for. */
const MOST_WAITING = 1 << 20;
const POLICY = 1008;
/** One window needs one, whatever number of runs it shows. */
const MOST_SOCKETS = 32;

export interface SocketOptions {
  readonly sessions: Sessions;
  /** Whose sessions this listener takes. */
  readonly kind: SessionKind;
  readonly places: Places;
  /** Takes the stored secrets out of what is sent. */
  readonly cleaner: Cleaner;
  readonly address: () => Address;
  readonly follow?: Pick<FollowRequest, "limits" | "pauseMs">;
  readonly aliveMs?: number;
}

export function serveSockets(server: Server, options: SocketOptions): { close(): void } {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MOST_BYTES,
    perMessageDeflate: false,
    handleProtocols: () => STREAM_PROTOCOL,
  });
  server.on("upgrade", (request, socket, head) => {
    // intentionally ignored: a browser that went away in the middle of the handshake has nobody to tell
    socket.on("error", () => undefined);
    let session: Session;
    try {
      check(request, options.address(), true);
      if (sockets.clients.size >= MOST_SOCKETS)
        throw new ApiError(429, "ERR_TOO_MANY_STREAMS", "too many windows are open", "safe");
      session = sessionOf(request, options);
    } catch (error) {
      refuse(socket, apiErrorOf(error));
      return;
    }
    sockets.handleUpgrade(request, socket, head, (open) => new Line(open, session, options));
  });
  return {
    close: () => {
      for (const open of sockets.clients) open.terminate();
      sockets.close();
    },
  };
}

function sessionOf(
  request: IncomingMessage,
  { sessions, kind }: Pick<SocketOptions, "sessions" | "kind">,
): Session {
  const words = (request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((one) => one.trim());
  const [protocol, ticket, ...more] = words;
  if (protocol !== STREAM_PROTOCOL || more.length > 0 || ticket?.startsWith(TICKET_PREFIX) !== true)
    throw new ApiError(401, "ERR_TICKET", "a WebSocket needs a ticket");
  const session = sessions.redeem(ticket.slice(TICKET_PREFIX.length), kind);
  if (session === null)
    throw new ApiError(401, "ERR_TICKET", "this ticket is not valid any more", "safe");
  return session;
}

function refuse(socket: Duplex, error: ApiError): void {
  // Such a connection belongs to no request any more, so nobody else ends it. A program that keeps its own end open would hold it for good.
  socket.once("finish", () => socket.destroy());
  const body = JSON.stringify({ v: API_VERSION, ok: false, error: failureOf(error) });
  socket.end(
    [
      `HTTP/1.1 ${error.status} Refused`,
      "Connection: close",
      "Content-Type: application/json",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "",
      body,
    ].join("\r\n"),
  );
}

/** One open WebSocket and the runs that it follows. */
class Line {
  readonly #socket: WebSocket;
  readonly #session: Session;
  readonly #options: SocketOptions;
  readonly #runs = new Map<string, AbortController>();
  #isAlive = true;

  constructor(socket: WebSocket, session: Session, options: SocketOptions) {
    this.#socket = socket;
    this.#session = session;
    this.#options = options;
    const onRevoked = () => socket.close(POLICY, "the session has ended");
    const beat = setInterval(() => this.#beat(), options.aliveMs ?? ALIVE_MS);
    session.ended.addEventListener("abort", onRevoked, { once: true });
    if (session.ended.aborted) onRevoked();
    socket.on("pong", () => {
      this.#isAlive = true;
    });
    socket.on("message", (bytes, isBinary) => this.#hear(isBinary ? null : bytes.toString()));
    // intentionally ignored: the end of the connection comes right after it, and it closes everything
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearInterval(beat);
      session.ended.removeEventListener("abort", onRevoked);
      for (const run of this.#runs.values()) run.abort();
    });
  }

  /** A browser that has gone without a word is noticed here. */
  #beat(): void {
    if (!this.#isAlive) {
      this.#socket.terminate();
      return;
    }
    this.#isAlive = false;
    this.#socket.ping();
    // The browser answers the ping by itself and tells nobody. The page has to know too that the line is good.
    this.#say({ type: "alive", run_id: null });
  }

  #hear(text: string | null): void {
    let runId: string | null = null;
    try {
      const request = requestIn(text);
      runId = request.run_id;
      if (request.type === "leave") this.#runs.get(runId)?.abort();
      else this.#follow(runId, request.after);
    } catch (error) {
      // Whoever asks on and takes no answer would fill the memory of the server.
      if (this.#socket.bufferedAmount > MOST_WAITING) this.#socket.terminate();
      this.#say({ run_id: runId, type: "failure", error: failureOf(error) });
    }
  }

  #follow(runId: string, after: number): void {
    if (this.#runs.has(runId)) throw badRequest("this run is followed already");
    const giveBack = this.#options.places.take(this.#session);
    const end = new AbortController();
    this.#runs.set(runId, end);
    const signal = AbortSignal.any([end.signal, this.#session.ended]);
    const read = async () => {
      // Whether the session may see the run is asked for each stream anew, and whether its device is still paired.
      await stillPaired(this.#options.sessions, this.#session);
      await runFor(this.#session, runId);
      const line = this.#session.kernel;
      const request = { line, runId, after, signal, ...this.#options.follow };
      for await (const message of followAs(this.#session, request, this.#options.cleaner)) {
        this.#say({ run_id: runId, ...message });
        await this.#drained(signal);
      }
    };
    read()
      .catch(async (error: unknown) => {
        const clean = await this.#options.cleaner.failure(error);
        const told = this.#session.device === null ? clean : failureForPhone(error, clean);
        if (!signal.aborted) this.#say({ run_id: runId, type: "failure", error: failureOf(told) });
      })
      .finally(() => {
        this.#runs.delete(runId);
        end.abort();
        giveBack();
      });
  }

  /** Waits while the browser has not taken enough of what was sent. */
  async #drained(signal: AbortSignal): Promise<void> {
    while (this.#socket.bufferedAmount > MOST_WAITING && !signal.aborted)
      await new Promise((done) => setTimeout(done, 20));
  }

  #say(message: SocketMessage | (PhoneMessage & { readonly run_id: string })): void {
    if (this.#socket.readyState === this.#socket.OPEN) this.#socket.send(JSON.stringify(message));
  }
}

const REQUESTS = { follow: ["type", "run_id", "after"], leave: ["type", "run_id"] } as const;

function requestIn(text: string | null): SocketRequest {
  if (text === null) throw badRequest("only text is read here");
  const value = parseStrict(text, MOST_BYTES) as Partial<Record<string, unknown>> | null;
  const type = value !== null && typeof value === "object" ? value.type : undefined;
  if (value === null || (type !== "follow" && type !== "leave"))
    throw badRequest("a stream knows only the requests follow and leave");
  const names: readonly string[] = REQUESTS[type];
  if (Object.keys(value).some((name) => !names.includes(name)) || typeof value.run_id !== "string")
    throw badRequest(`${type} has the fields ${names.join(", ")}`);
  if (type === "leave") return { type, run_id: value.run_id };
  if (typeof value.after !== "number" || !Number.isSafeInteger(value.after) || value.after < 0)
    throw badRequest("after has to be the number of an event");
  return { type, run_id: value.run_id, after: value.after };
}
