/**
 * The events of a session, as the phone reads them: server-sent events on the one stream that the phone may read (plan H13). The
 * phone sends its token with each request. After a break it goes on after the last event it has, so the conversation misses nothing,
 * and a stream that says nothing for too long is taken for dead.
 */
import { API, CSRF_HEADER, type StreamMessage } from "@harness/bff/wire";
import { tokenNow } from "./api.ts";

/** The server says something at least every 15 seconds. A stream silent for longer than this is dead. */
const SILENCE_MS = 40_000;
/** How long the phone waits before it asks again after a break. */
const AGAIN_MS = 3_000;

/** Where the reading stands: it is asked, it is open, or it is trying again. */
export type Line = "opening" | "live" | "reconnecting";

export interface Following {
  readonly messages: (batch: readonly StreamMessage[]) => void;
  /** The stream is open, or it is trying again. A refusal with a status is given to `refused`. */
  readonly line: (line: Line) => void;
  readonly refused: (status: number) => void;
}

/** Reads the events of a session from its beginning on. Gives the function that stops the reading. */
export function followSession(sessionId: string, on: Following): () => void {
  const stop = new AbortController();
  let cursor = 0;

  void (async () => {
    while (!stop.signal.aborted) {
      const late = new AbortController();
      const onStop = () => late.abort();
      stop.signal.addEventListener("abort", onStop);
      let silence = setTimeout(() => late.abort(), SILENCE_MS);
      const again = () => {
        clearTimeout(silence);
        silence = setTimeout(() => late.abort(), SILENCE_MS);
      };
      on.line("opening");
      try {
        const headers: Record<string, string> = { accept: "text/event-stream" };
        const token = tokenNow();
        if (token !== "") headers[CSRF_HEADER] = token;
        if (cursor > 0) headers["last-event-id"] = String(cursor);
        const response = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}/events`, {
          headers,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: late.signal,
        });
        if (!response.ok || response.body === null) {
          on.refused(response.status);
          return;
        }
        on.line("live");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let pending = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          again();
          pending += decoder.decode(value, { stream: true });
          const blocks = pending.split("\n\n");
          pending = blocks.pop() ?? "";
          const batch: StreamMessage[] = [];
          for (const block of blocks) {
            const message = messageOf(block);
            if (message === null) continue;
            if (message.type === "event") cursor = message.event.run_seq;
            else if (message.type === "reset") cursor = message.cursor;
            batch.push(message);
          }
          if (batch.length > 0) on.messages(batch);
        }
      } catch {
        // intentionally ignored: a break is not a refusal, and the reading begins again after the last event it has
      } finally {
        clearTimeout(silence);
        stop.signal.removeEventListener("abort", onStop);
      }
      if (stop.signal.aborted) return;
      on.line("reconnecting");
      await new Promise((done) => setTimeout(done, AGAIN_MS));
    }
  })();

  return () => stop.abort();
}

/** One message of the stream: its event name and its data, as the server writes them. Other lines are not messages. */
function messageOf(block: string): StreamMessage | null {
  let type = "";
  let data = "";
  for (const line of block.split("\n")) {
    if (line.startsWith("event: ")) type = line.slice("event: ".length);
    else if (line.startsWith("data: ")) data += line.slice("data: ".length);
  }
  if (type === "" || data === "") return null;
  try {
    return { type, ...JSON.parse(data) } as StreamMessage;
  } catch {
    // intentionally ignored: a message that is not JSON is not a message of the stream
    return null;
  }
}
