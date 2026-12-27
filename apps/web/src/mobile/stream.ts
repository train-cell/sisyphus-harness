/**
 * The events of the runs of a session, as the phone reads them. The reader keeps two streams open at most: one for the run that
 * is live, and one for the runs that have ended, which it reads one after the other, the newest first. Each run has a cursor of its
 * own, so a break or a refusal for want of a place leaves nothing out and sends nothing twice. An ended run is read to its end and
 * not asked again, until the list shows that it changed since then.
 */
import { API, CSRF_HEADER, type RunList, type StreamMessage } from "@harness/bff/wire";
import { call, tokenNow } from "./api.ts";

/** The runs of one page of the list. The newest page is read at first; older runs wait until the person asks for them. */
export const RECENT = 10;
/** The most runs that the server lists in one answer. A long conversation is listed in few requests, because a phone has only so many a minute. */
const MOST_LISTED = 100;
/** The server says something at least every 15 seconds. A stream silent for longer than this is dead. */
const SILENCE_MS = 40_000;
/**
 * So many runs that have ended are read in one minute. A phone has 120 requests a minute for everything, and a long conversation must not
 * use up the ones of the questions, of a message and of the list.
 */
const MOST_ENDED = 60;
const MINUTE_MS = 60_000;
/** How long the phone waits before it asks again after a break. */
const AGAIN_MS = 3_000;
/** How long the phone waits when the server refuses a stream for want of a place and does not say how long. */
const BUSY_MS = 2_000;
/** The longest wait that the phone takes from a Retry-After header. */
const MOST_WAIT_MS = 5_000;

const ENDED = new Set(["succeeded", "failed", "cancelled", "budget_exhausted"]);

/** Whether a run has ended. A run that has ended can go on again; the list shows when. */
export const hasEnded = (state: string): boolean => ENDED.has(state);

export type Run = RunList["runs"][number];

/** Where the reading of a live run stands. */
export type Line = "opening" | "live" | "reconnecting";

/** The runs of a session, the newest first: `pages` pages of RECENT runs each. `more` says that older runs can be asked for. */
export async function listRuns(
  sessionId: string,
  pages: number,
): Promise<{ runs: Run[]; more: boolean }> {
  const runs: Run[] = [];
  let cursor: string | null = null;
  let more = true;
  for (let left = pages * RECENT; left > 0 && more; left -= MOST_LISTED) {
    const after: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const answer: RunList = await call<RunList>(
      "GET",
      `/runs?session_id=${encodeURIComponent(sessionId)}&limit=${Math.min(left, MOST_LISTED)}${after}`,
    );
    runs.push(...answer.runs);
    cursor = answer.next_cursor;
    more = answer.has_more && cursor !== null;
  }
  return { runs, more };
}

export interface Host {
  /** A batch of messages of a run; `live` says that the run was live when its reading began. */
  readonly messages: (runId: string, live: boolean, batch: readonly StreamMessage[]) => void;
  readonly line: (runId: string, line: Line) => void;
  /** The end of a run has been read. */
  readonly ended: (runId: string, live: boolean) => void;
  /** The server refuses the run for good: 401, 403 or 404. */
  readonly refused: (runId: string, status: number) => void;
}

type Outcome =
  | { readonly kind: "ended" }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "stopped" };

export class Reading {
  readonly #host: Host;
  readonly #stop = new AbortController();
  /** The last event of each run that the phone has. */
  readonly #cursors = new Map<string, number>();
  /** The runs as the last list showed them. */
  readonly #states = new Map<string, Run>();
  /** Runs read to their end (or refused), and not asked again. */
  readonly #done = new Set<string>();
  /** Runs whose end was read; the next list fixes the version of them that counts as read. */
  readonly #accept = new Set<string>();
  /** The version (updated_at) of each run as it was when its reading ended. */
  readonly #readAt = new Map<string, string>();
  readonly #busy = new Set<string>();
  #order: readonly string[] = [];
  /** When the readings of the last minute began, for the runs that have ended. */
  #begun: number[] = [];
  #liveFree = true;
  #endedFree = true;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Stops every stream of this reading. */
  stop(): void {
    this.#stop.abort();
  }

  /** The runs as the list shows them now, the newest first. Reads what is not read yet, and what changed since it was read. */
  show(runs: readonly Run[]): void {
    this.#order = runs.map((run) => run.run_id);
    for (const run of runs) {
      const id = run.run_id;
      this.#states.set(id, run);
      if (!hasEnded(run.state)) {
        // A live run is followed; a run that went on again is no longer read as ended.
        this.#done.delete(id);
        this.#accept.delete(id);
      } else if (this.#done.has(id)) {
        if (this.#accept.has(id)) {
          this.#accept.delete(id);
          this.#readAt.set(id, run.updated_at);
        } else if (this.#readAt.get(id) !== run.updated_at) {
          // The run changed after it was read: it went on again, and its new events are read.
          this.#done.delete(id);
        }
      }
    }
    this.#pump();
  }

  #pump(): void {
    if (this.#stop.signal.aborted) return;
    if (this.#liveFree) {
      const id = this.#next(true);
      if (id !== undefined) this.#start(id, true);
    }
    if (this.#endedFree) {
      const id = this.#next(false);
      if (id === undefined) return;
      const now = Date.now();
      this.#begun = this.#begun.filter((at) => at > now - MINUTE_MS);
      const [oldest] = this.#begun;
      if (oldest !== undefined && this.#begun.length >= MOST_ENDED) {
        // The place stays taken until the minute has room again.
        this.#endedFree = false;
        void pause(oldest + MINUTE_MS - now, this.#stop.signal).then(() => {
          this.#endedFree = true;
          this.#pump();
        });
        return;
      }
      this.#begun.push(now);
      this.#start(id, false);
    }
  }

  #next(live: boolean): string | undefined {
    return this.#order.find((id) => {
      const run = this.#states.get(id);
      return (
        run !== undefined &&
        !this.#busy.has(id) &&
        !this.#done.has(id) &&
        hasEnded(run.state) === !live
      );
    });
  }

  #start(id: string, live: boolean): void {
    this.#busy.add(id);
    if (live) this.#liveFree = false;
    else this.#endedFree = false;
    void this.#read(id, live).then((outcome) => {
      this.#busy.delete(id);
      if (live) this.#liveFree = true;
      else this.#endedFree = true;
      if (outcome.kind === "ended") {
        this.#done.add(id);
        this.#accept.add(id);
        this.#host.ended(id, live);
      } else if (outcome.kind === "refused") {
        this.#done.add(id);
        this.#accept.add(id);
        this.#host.refused(id, outcome.status);
      }
      this.#pump();
    });
  }

  /** Reads one run from its cursor on, until it ends. A place that the server does not give now is waited for, and asked again. */
  async #read(runId: string, live: boolean): Promise<Outcome> {
    const stop = this.#stop.signal;
    for (;;) {
      if (stop.aborted) return { kind: "stopped" };
      const late = new AbortController();
      const cut = () => late.abort();
      stop.addEventListener("abort", cut);
      let silence = setTimeout(cut, SILENCE_MS);
      const again = () => {
        clearTimeout(silence);
        silence = setTimeout(cut, SILENCE_MS);
      };
      let wait = AGAIN_MS;
      try {
        if (live) this.#host.line(runId, "opening");
        const headers: Record<string, string> = { accept: "text/event-stream" };
        const token = tokenNow();
        if (token !== "") headers[CSRF_HEADER] = token;
        const cursor = this.#cursors.get(runId) ?? 0;
        if (cursor > 0) headers["last-event-id"] = String(cursor);
        const response = await fetch(`${API}/runs/${encodeURIComponent(runId)}/events`, {
          headers,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: late.signal,
        });
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          return { kind: "refused", status: response.status };
        }
        if (response.status === 429) {
          // A refusal for want of a place is not a refusal of the run: the place comes back when another stream ends.
          wait = retryIn(response);
        } else if (response.ok && response.body !== null) {
          if (live) this.#host.line(runId, "live");
          const outcome = await this.#consume(runId, live, response.body, again);
          if (outcome !== "again")
            return outcome === "ended" ? { kind: "ended" } : { kind: "stopped" };
        }
      } catch {
        // intentionally ignored: a break of the line is not a refusal, and the reading begins again after the last event it has
      } finally {
        clearTimeout(silence);
        stop.removeEventListener("abort", cut);
      }
      if (stop.aborted) return { kind: "stopped" };
      if (live) this.#host.line(runId, "reconnecting");
      await pause(wait, stop);
    }
  }

  async #consume(
    runId: string,
    live: boolean,
    body: ReadableStream<Uint8Array>,
    again: () => void,
  ): Promise<"ended" | "again" | "stopped"> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return "again";
      again();
      pending += decoder.decode(value, { stream: true });
      const blocks = pending.split("\n\n");
      pending = blocks.pop() ?? "";
      const batch: StreamMessage[] = [];
      let finished = false;
      for (const block of blocks) {
        const message = messageOf(block);
        if (message === null) continue;
        if (message.type === "ended") {
          finished = true;
          continue;
        }
        if (message.type === "event") {
          // An event that the phone has is not taken again, so a stream that starts over sends nothing twice.
          if (message.event.run_seq <= (this.#cursors.get(runId) ?? 0)) continue;
          this.#cursors.set(runId, message.event.run_seq);
        } else if (message.type === "reset") {
          this.#cursors.set(runId, message.cursor);
        }
        batch.push(message);
      }
      if (batch.length > 0) this.#host.messages(runId, live, batch);
      if (finished) {
        await reader.cancel();
        return "ended";
      }
    }
  }
}

/** The wait that the server asks for, in milliseconds, or the short wait when it asks for none. */
function retryIn(response: Response): number {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MOST_WAIT_MS) : BUSY_MS;
}

/** Waits, unless the reading is stopped first. */
function pause(ms: number, stop: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    stop.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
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
