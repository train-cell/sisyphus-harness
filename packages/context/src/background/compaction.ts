/**
 * Compaction beside the conversation (plan 7.3: it "starts early and runs in the background, so the user does not wait"). The
 * slow half of a compaction is the summary. It is written from the conversation as it was at one turn border, while the turns
 * go on and people type. The fast half is the compaction itself (compaction/compact.ts), done at a later turn border: it reads
 * the state of now, saves the one handoff and compares the pinned fields word for word.
 *
 * The summary is used only while the conversation that it was made from is still the beginning of the session. Until the swap
 * nothing is stored and nothing is changed, so whatever goes wrong before it costs only the summary.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  type CompactionInput,
  type CompactionPorts,
  type CompactionResult,
  compact,
  type SummaryKind,
} from "../compaction/compact.ts";
import { cutAt, sizesOf } from "../compaction/cut.ts";
import { MOST_FAILURES, openFailures } from "../compaction/facts.ts";
import { extractSummary, MOST_SUMMARY_CHARS, type SummaryWriter } from "../compaction/summary.ts";
import type { Conversation } from "../conversation.ts";
import type { Counted, TokenCounter } from "../counting/counter.ts";
import { ContextError, codeOf } from "../errors.ts";
import type { ContextMessage } from "../messages.ts";
import type { CompactionPolicy, Room } from "../slots/reserve.ts";

/** A model on this computer reads a long conversation slowly. After this time its summary would be of yesterday. */
const LIMIT_MS = 300_000;
/** How long a full window waits for a summary that is on its way. */
const PATIENCE_MS = 20_000;
/** After a failure the window has to fill up by this part before the next try. */
const NEXT_TRY = 0.05;

export interface BackgroundOptions {
  readonly writer: SummaryWriter;
  /** Whom the writer asks. */
  readonly asks?: SummaryKind;
  readonly limitMs?: number;
  readonly patienceMs?: number;
  readonly note?: (text: string) => void;
  /** Called when a compaction begins, in the background or because the window is full. */
  readonly onStart?: () => void;
}

/** The moment before a request, in which nobody changes the conversation. */
export interface TurnBorder {
  readonly room: Room;
  readonly policy: CompactionPolicy;
  readonly input: CompactionInput;
  readonly ports: Omit<CompactionPorts, "writer">;
}

interface Prepared {
  readonly older: readonly ContextMessage[];
  readonly summary: string;
}

interface Job {
  /** The conversation from which the summary is made. */
  readonly from: Conversation;
  readonly counter: TokenCounter;
  readonly stop: AbortController;
  /** Never rejects. */
  readonly ended: Promise<void>;
  /** What came of it, as soon as it ended. */
  result: Prepared | { readonly code: string } | null;
}

export class BackgroundCompaction {
  readonly #options: BackgroundOptions;
  #job: Job | null = null;
  /** Below this use of the window nothing is tried again. */
  #notBefore = 0;
  #isStopped = false;

  constructor(options: BackgroundOptions) {
    this.#options = options;
  }

  get isWorking(): boolean {
    return this.#job !== null;
  }

  /** Swaps in what is ready, or begins when it is time. Null: the conversation goes on as it is. */
  async atBorder(border: TurnBorder): Promise<CompactionResult | null> {
    if (this.#isStopped) return null;
    const { room, policy, input, ports } = border;
    const isFull = room.left < 0;
    this.#dropForeign(input.conversation);
    if (this.#job !== null) {
      if (isFull && this.#job.result === null) await this.#waitFor(this.#job, ports.signal);
      const job = this.#job;
      const { result } = job;
      if (result !== null) {
        this.#job = null;
        if (!isFull) return this.#swap(job, border);
        if (await this.#makesRoom(job, border)) {
          const done = await this.#swap(job, border);
          // A summary that was refused leaves a conversation that does not fit, so the rules write one.
          if (done.outcome === "compacted") return done;
        }
      } else if (!isFull) return null;
    }
    if (isFull) return this.#now(border);
    if (room.shouldCompact(policy) && room.used >= this.#notBefore) this.#begin(border);
    return null;
  }

  /** The run is over. A summary that nobody will read is not written to its end. */
  stop(): void {
    this.#isStopped = true;
    this.#drop();
  }

  #drop(): void {
    this.#job?.stop.abort(new ContextError("ERR_COMPACTION_DROPPED", "nobody needs it any more"));
    this.#job = null;
  }

  #dropForeign(now: Conversation): void {
    if (this.#job === null || isBeginningOf(this.#job.from, now)) return;
    this.#drop();
    this.#options.note?.("a summary is not used: it was made from another conversation");
  }

  #begin({ input, ports }: TurnBorder): void {
    this.#options.onStart?.();
    const stop = new AbortController();
    const counter = remembering(ports.counter);
    const from = input.conversation;
    const signals = [stop.signal, ...(ports.signal === undefined ? [] : [ports.signal])];
    const job: Job = {
      from,
      counter,
      stop,
      result: null,
      ended: this.#prepare(input, { ...ports, counter }, signals).then((result) => {
        job.result = result;
      }),
    };
    this.#job = job;
  }

  async #prepare(
    input: CompactionInput,
    ports: Omit<CompactionPorts, "writer">,
    signals: readonly AbortSignal[],
  ): Promise<Prepared | { code: string }> {
    const slow = AbortSignal.timeout(this.#options.limitMs ?? LIMIT_MS);
    const signal = AbortSignal.any([slow, ...signals]);
    try {
      return await unlessAborted(this.#write(input, ports, signal), signal);
    } catch (error) {
      if (slow.aborted) return { code: "ERR_COMPACTION_SLOW" };
      const code = codeOf(error);
      return { code: code === "ERR_INTERNAL" ? "ERR_COMPACTION_WRITER" : code };
    }
  }

  async #write(
    { conversation, keepTokens, maxSummaryChars }: CompactionInput,
    ports: Omit<CompactionPorts, "writer">,
    signal: AbortSignal,
  ): Promise<Prepared> {
    const { messages } = conversation;
    const cut = cutAt(messages, await sizesOf(messages, ports.counter), keepTokens);
    if (cut === 0) throw new ContextError("ERR_NOTHING_TO_COMPACT", "every message is new");
    const older = messages.slice(0, cut);
    const open = openFailures(older, messages.slice(cut));
    const failures = open.slice(-MOST_FAILURES);
    const given = {
      messages: older,
      pinned: await ports.readState(),
      failures,
      moreFailures: open.length - failures.length,
      maxChars: Math.min(maxSummaryChars ?? MOST_SUMMARY_CHARS, MOST_SUMMARY_CHARS),
    };
    return { older, summary: await this.#options.writer(given, signal) };
  }

  async #waitFor(job: Job, signal: AbortSignal | undefined): Promise<void> {
    const enough = new AbortController();
    const stop = AbortSignal.any([enough.signal, ...(signal === undefined ? [] : [signal])]);
    const patience = sleep(this.#options.patienceMs ?? PATIENCE_MS, undefined, { signal: stop });
    // intentionally ignored: the wait ends early when the summary is there or when the run was cancelled
    await Promise.race([job.ended, patience.catch(() => undefined)]);
    enough.abort();
    signal?.throwIfAborted();
  }

  /** Whether the window is no longer full with this summary. What came meanwhile can be larger than what it takes away. */
  async #makesRoom({ result, counter }: Job, { room, input }: TurnBorder): Promise<boolean> {
    if (result === null || "code" in result) return false;
    const { messages } = input.conversation;
    const sizes = await sizesOf(messages, counter);
    const gone = sum(sizes.slice(0, result.older.length));
    const summary = await counter.count(result.summary);
    return room.left + gone - (summary.available ? summary.count.upper_bound : gone) >= 0;
  }

  /** The compaction itself, with the summary that is there already. */
  async #swap(job: Job, border: TurnBorder): Promise<CompactionResult> {
    const { result, counter } = job;
    if (result === null || "code" in result)
      return this.#kept(border, result?.code ?? "ERR_COMPACTION_WRITER");
    const { messages } = border.input.conversation;
    const cut = result.older.length;
    const writer: SummaryWriter = async (asked) => {
      // It cuts by the same sizes, so it asks for the same messages. A summary of others would lose some of them.
      if (asked.messages.length === cut) return result.summary;
      throw new ContextError("ERR_SNAPSHOT_FOREIGN", "the summary was made from other messages");
    };
    try {
      const sizes = await sizesOf(messages, counter);
      const keepTokens = sum(sizes.slice(cut));
      const input = { ...border.input, keepTokens };
      const done = await compact(input, { ...border.ports, counter, writer });
      if (done.outcome === "rejected") this.#failed(border);
      return { ...done, summary: this.#options.asks ?? "rules" };
    } catch (error) {
      if (border.ports.signal?.aborted) throw error;
      // The conversation from before is untouched, so the run goes on with it.
      return this.#kept(border, codeOf(error));
    }
  }

  /** The window is full: the next request waits for a summary by rules, which needs no model. */
  async #now({ input, ports }: TurnBorder): Promise<CompactionResult> {
    this.#drop();
    this.#options.onStart?.();
    return { ...(await compact(input, { ...ports, writer: extractSummary })), summary: "rules" };
  }

  #kept(border: TurnBorder, code: string): CompactionResult {
    this.#failed(border);
    const { conversation } = border.input;
    return { outcome: "rejected", conversation, code, lost: [], diff: null };
  }

  #failed({ room }: TurnBorder): void {
    this.#notBefore = room.used * (1 + NEXT_TRY);
  }
}

const sum = (numbers: readonly number[]) => numbers.reduce((total, size) => total + size, 0);

/** Whether everything that `from` has is still the beginning of `now`. */
function isBeginningOf(from: Conversation, now: Conversation): boolean {
  if (from.sessionId !== now.sessionId || from.epoch !== now.epoch) return false;
  if (from.messages.length > now.messages.length) return false;
  // Each look at the messages of a conversation makes a copy of all of them.
  const { messages } = now;
  return from.messages.every((message, at) => {
    const other = messages[at];
    return message === other || isDeepStrictEqual(message, other);
  });
}

/** The same text is counted once: the messages of the summary are counted again at the swap, when somebody waits. */
function remembering(counter: TokenCounter): TokenCounter {
  const known = new Map<string, Counted>();
  return {
    count: async (text, options) => {
      const found = options === undefined ? known.get(text) : undefined;
      if (found !== undefined) return found;
      const counted = await counter.count(text, options);
      if (options === undefined && counted.available) known.set(text, counted);
      return counted;
    },
  };
}

/** The work, or the reason of the signal: a writer that listens to nobody keeps nobody waiting. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
