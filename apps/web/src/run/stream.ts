/**
 * Follows a run (plan Appendix C "Replay and resync"), over a WebSocket: a browser keeps only six requests to one server open at a time, for
 * all of its windows together, and a stream that never ends would take one of them for each window. Then no window could load, answer or
 * stop anything any more. After a connection that broke it goes on after the last event that has arrived, so a reader misses nothing.
 */
import {
  type NewTicket,
  type SocketMessage,
  type SocketRequest,
  STREAM_PATH,
  STREAM_PROTOCOL,
  type StreamMessage,
  TICKET_PREFIX,
} from "@harness/bff/wire";
import { ApiFailed, change } from "../api/client.ts";

/**
 * `replaying`: what has happened so far is on its way. `reconnecting`: the server does not answer. `full`: it does, and has too many windows.
 * `kernel_lost`: the kernel behind it does not answer.
 */
export type Line =
  "opening" | "replaying" | "live" | "reconnecting" | "full" | "kernel_lost" | "ended";

export interface Following {
  readonly messages: (batch: readonly StreamMessage[]) => void;
  readonly line: (line: Line) => void;
  /** It makes no sense to go on. */
  readonly failed: (error: unknown) => void;
}

/** The server says something at least every 15 seconds. A connection that is silent for longer is dead. */
const SILENCE_MS = 40_000;
/** The screen is drawn once for all that comes within this time, and not once for each word. */
const BATCH_MS = 40;
const LONGEST_PAUSE_MS = 4_000;

/** Begins to follow, and gives the function that stops it. */
export function follow(runId: string, after: number, on: Following): () => void {
  const stop = new AbortController();
  const { signal } = stop;
  let cursor = after;
  let waiting: StreamMessage[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (signal.aborted || waiting.length === 0) return;
    const batch = waiting;
    waiting = [];
    on.messages(batch);
  };
  const take = (message: StreamMessage) => {
    if (message.type === "event") cursor = message.event.run_seq;
    else if (message.type !== "lost" && message.type !== "failure") cursor = message.cursor;
    waiting.push(message);
    timer ??= setTimeout(flush, BATCH_MS);
  };

  void (async () => {
    for (let tries = 0; !signal.aborted; tries += 1) {
      let lost: Line = "reconnecting";
      try {
        for await (const message of read(runId, cursor, signal)) {
          if (message.type === "failure") throw new ApiFailed(0, message.error);
          tries = 0;
          take(message);
          if (message.type === "lost") on.line("kernel_lost");
          if (message.type === "live") {
            // Whoever reads "live" sees everything that came before it.
            flush();
            on.line("live");
          }
          if (message.type === "ended") {
            flush();
            on.line("ended");
            return;
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiFailed && error.retry === "never") {
          flush();
          on.failed(error);
          return;
        }
        if (error instanceof ApiFailed && error.code.startsWith("ERR_TOO_MANY")) lost = "full";
      }
      flush();
      on.line(lost);
      await pause(Math.min(LONGEST_PAUSE_MS, 200 * 2 ** Math.min(tries, 10)), signal);
    }
  })();

  return () => {
    stop.abort();
    clearTimeout(timer);
  };
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      done();
    });
  });

/** What the server says about a run after an event. It ends when the connection does, and nobody says why. */
async function* read(
  runId: string,
  after: number,
  signal: AbortSignal,
): AsyncGenerator<StreamMessage> {
  const own = new AbortController();
  const end = () => own.abort();
  signal.addEventListener("abort", end, { once: true });
  let silence = setTimeout(end, SILENCE_MS);
  let socket: WebSocket | null = null;
  try {
    const ask = { signal: own.signal };
    const { ticket } = await change<NewTicket>("POST", "/auth/ws-ticket", {}, ask);
    const address = new URL(STREAM_PATH, location.href);
    address.protocol = "ws:";
    socket = new WebSocket(address, [STREAM_PROTOCOL, `${TICKET_PREFIX}${ticket}`]);
    const request: SocketRequest = { type: "follow", run_id: runId, after };
    for await (const message of heard(socket, request, own.signal)) {
      clearTimeout(silence);
      silence = setTimeout(end, SILENCE_MS);
      if (message.type !== "alive") yield message;
    }
  } finally {
    clearTimeout(silence);
    signal.removeEventListener("abort", end);
    socket?.close();
  }
}

/** Asks as soon as the connection is there, and gives what comes, in its order. */
async function* heard(
  socket: WebSocket,
  request: SocketRequest,
  signal: AbortSignal,
): AsyncGenerator<SocketMessage> {
  let waiting: SocketMessage[] = [];
  let isOver = signal.aborted;
  // Only there while nothing has come and somebody waits.
  let wake: (() => void) | null = null;
  const over = () => {
    isOver = true;
    wake?.();
  };
  signal.addEventListener("abort", over, { once: true });
  socket.onopen = () => socket.send(JSON.stringify(request));
  socket.onclose = over;
  socket.onmessage = ({ data }) => {
    waiting.push(JSON.parse(String(data)) as SocketMessage);
    wake?.();
  };
  for (;;) {
    const batch = waiting;
    waiting = [];
    yield* batch;
    if (waiting.length > 0) continue;
    if (isOver) return;
    await new Promise<void>((done) => {
      wake = done;
    });
  }
}
