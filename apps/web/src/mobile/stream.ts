/**
 * The events of the runs of a session, as the phone reads them: server-sent events, one stream for each run, and each run with a cursor
 * of its own. After a break the stream of a run goes on after the last event of that run, so nothing is left out and nothing is sent
 * twice. A run that has ended is read to its end once, and its stream closes; it is not asked for again.
 */
import { API, CSRF_HEADER, type RunList, type StreamMessage } from "@harness/bff/wire";
import { call, tokenNow } from "./api.ts";

/** The server says something at least every 15 seconds. A stream silent for longer than this is dead. */
const SILENCE_MS = 40_000;
/** How long the phone waits before it asks again after a break. */
const AGAIN_MS = 3_000;
/** The pages of the runs of one session that are read, at most. */
const MOST_PAGES = 20;

/** Where the reading of one run stands: it is asked, it is open, or it is trying again. */
export type Line = "opening" | "live" | "reconnecting";

const ENDED = new Set(["succeeded", "failed", "cancelled", "budget_exhausted"]);

/** Whether a run has ended: nothing more happens in it, so it is read once. */
export const hasEnded = (state: string): boolean => ENDED.has(state);

/** The runs of a session, the oldest first. The server answers the newest first, page by page. */
export async function listRuns(sessionId: string): Promise<RunList["runs"]> {
  const found: RunList["runs"][number][] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MOST_PAGES; page += 1) {
    const after = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const answer = await call<RunList>(
      "GET",
      `/runs?session_id=${encodeURIComponent(sessionId)}&limit=100${after}`,
    );
    found.push(...answer.runs);
    if (!answer.has_more || answer.next_cursor === null) break;
    cursor = answer.next_cursor;
  }
  return found.reverse();
}

export interface RunReading {
  readonly messages: (batch: readonly StreamMessage[]) => void;
  /** The run has ended, and its stream is over. */
  readonly ended: () => void;
  readonly line: (line: Line) => void;
  /** A refusal with its status, and no more reading of this run. */
  readonly refused: (status: number) => void;
}

/** Reads the events of one run from its beginning on. Gives the function that stops the reading. */
export function followRun(runId: string, on: RunReading): () => void {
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
      let finished = false;
      try {
        const headers: Record<string, string> = { accept: "text/event-stream" };
        const token = tokenNow();
        if (token !== "") headers[CSRF_HEADER] = token;
        if (cursor > 0) headers["last-event-id"] = String(cursor);
        const response = await fetch(`${API}/runs/${encodeURIComponent(runId)}/events`, {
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
            if (message.type === "ended") {
              finished = true;
              continue;
            }
            if (message.type === "event") {
              // An event that the phone has is not taken again, so a stream that starts over sends nothing twice.
              if (message.event.run_seq <= cursor) continue;
              cursor = message.event.run_seq;
            } else if (message.type === "reset") cursor = message.cursor;
            batch.push(message);
          }
          if (batch.length > 0) on.messages(batch);
          if (finished) {
            await reader.cancel();
            break;
          }
        }
      } catch {
        // intentionally ignored: a break is not a refusal, and the reading begins again after the last event it has
      } finally {
        clearTimeout(silence);
        stop.signal.removeEventListener("abort", onStop);
      }
      if (finished) {
        on.ended();
        return;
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
