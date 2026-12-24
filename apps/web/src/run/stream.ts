/**
 * Follows a run (plan Appendix C "Replay and resync"). The browser has a reader for such streams, but it hides why a stream has ended and
 * sends no headers. This one goes on after the last event that has arrived, so a reader whose connection breaks misses nothing.
 */
import type { StreamMessage } from "@harness/bff/wire";
import { ApiFailed, dataOf, reach, Unreachable } from "./api.ts";

/**
 * `replaying`: what has happened so far is on its way. `reconnecting`: the server does not answer. `kernel_lost`: the server does, but the
 * kernel behind it does not.
 */
export type Line = "opening" | "replaying" | "live" | "reconnecting" | "kernel_lost" | "ended";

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
      try {
        for await (const message of read(runId, cursor, signal)) {
          tries = 0;
          if (message.type === "failure") throw new ApiFailed(0, message.error);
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
      }
      flush();
      on.line("reconnecting");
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

async function* read(
  runId: string,
  after: number,
  signal: AbortSignal,
): AsyncGenerator<StreamMessage> {
  const own = new AbortController();
  const end = () => own.abort();
  signal.addEventListener("abort", end, { once: true });
  let silence = setTimeout(end, SILENCE_MS);
  try {
    const response = await reach(`/runs/${encodeURIComponent(runId)}/events`, {
      headers: { accept: "text/event-stream", "last-event-id": `${after}` },
      signal: own.signal,
    });
    if (!response.ok || response.body === null) {
      await dataOf(response);
      throw new Unreachable("the server gave no stream");
    }
    const text = response.body.pipeThrough(new TextDecoderStream());
    const parse = parser();
    for await (const part of chunksOf(text)) {
      clearTimeout(silence);
      silence = setTimeout(end, SILENCE_MS);
      yield* parse(part);
    }
  } finally {
    clearTimeout(silence);
    signal.removeEventListener("abort", end);
    own.abort();
  }
}

/** Not every browser can go through a stream with `for await`. */
async function* chunksOf(stream: ReadableStream<string>): AsyncGenerator<string> {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

/** Puts the messages together from pieces that end anywhere. */
export function parser(): (part: string) => Generator<StreamMessage> {
  let rest = "";
  return function* (part) {
    rest += part;
    for (let end = rest.indexOf("\n\n"); end >= 0; end = rest.indexOf("\n\n")) {
      const lines = rest.slice(0, end).split("\n");
      rest = rest.slice(end + 2);
      const type = lines.find((line) => line.startsWith("event: "))?.slice(7);
      const data = lines.find((line) => line.startsWith("data: "))?.slice(6);
      // A line that only says that the connection lives.
      if (type === undefined || data === undefined) continue;
      yield { type, ...(JSON.parse(data) as object) } as StreamMessage;
    }
  };
}
