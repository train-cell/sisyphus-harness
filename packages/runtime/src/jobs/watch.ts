/**
 * A background job of the model that is watched for words (plan §7.6). The run keeps the words of each watch. Between two calls of the
 * model the new lines of the job that have a word are written down in the outbox of the session, and the run takes them like the end of a job:
 * a line comes once, and the rows are the record of what the model was told.
 *
 * A watch starts at the end of the output that exists when it is set, so the lines printed before are left out (`job read` has them). It
 * ends with the run and with the job. At most 20 lines come at once, and at most 5 messages in a minute; what does not come is counted, and
 * the next message says how many. A line that is not finished waits for its end. Words are matched without regard to case.
 *
 * Whoever takes a run over finds no watch: the kernel ends the jobs of a run with its worker, and the next one hears of that end.
 */
import { type JsonValue, type KernelClient, KernelError } from "@harness/protocol";

/** Lines of one message at most: more are counted. */
export const WATCH_LINES_AT_ONCE = 20;
/** Messages of watched lines in one minute: more are counted. */
export const WATCH_DELIVERIES_A_MINUTE = 5;
const MINUTE_MS = 60_000;
/** What one read of the output takes at most. A longer line is cut where the read ends. */
const READ_BYTES = 65_536;
/** So often it is read between two calls. A job that prints more is caught up with after the next ones. */
const MOST_READS = 32;
const LINE_FEED = 0x0a;

export interface JobWatchOptions {
  readonly kernel: Pick<KernelClient, "call">;
  readonly runId: string;
  /** Writes one row of the outbox of the session, under a key that is the same for the same line. */
  readonly enqueue: (key: string, payload: JsonValue) => Promise<unknown>;
  /** The stored secrets come out of what a job has printed before it is written down. */
  readonly redact: (text: string) => string;
  readonly now: () => number;
}

interface Watch {
  readonly jobId: string;
  readonly words: readonly string[];
  /** The next byte of the output that has not been read. */
  offset: number;
  /** Lines with a word that were not given yet, because of the limits. */
  counted: number;
}

export class JobWatches {
  readonly #options: JobWatchOptions;
  readonly #watches = new Map<string, Watch>();
  /** When the messages of this minute were written: at most 5 of them. */
  readonly #deliveries: number[] = [];

  constructor(options: JobWatchOptions) {
    this.#options = options;
  }

  /** What the run answers for the job tool. A job that has ended has nothing to watch. */
  async watch(
    jobId: string,
    words: readonly string[],
  ): Promise<{ readonly ok: boolean; readonly text: string }> {
    try {
      const { job, total } = await this.#options.kernel.call("jobs.read", {
        job_id: jobId,
        offset: 0,
        limit: 1,
      });
      if (job.state !== "running") {
        return { ok: false, text: `job ${jobId} has ended already: there is nothing to watch` };
      }
      this.#watches.set(jobId, { jobId, words: [...words], offset: total, counted: 0 });
      return {
        ok: true,
        text: `watching job ${jobId} for ${words.join(", ")}: its new lines with them come to you between your calls`,
      };
    } catch (error) {
      return { ok: false, text: `job ${jobId} cannot be watched: ${(error as Error).message}` };
    }
  }

  /** Reads what the watched jobs printed since the last read, and writes down the lines that have a word. */
  async collect(): Promise<void> {
    for (const watch of [...this.#watches.values()]) {
      const matches: string[] = [];
      let refusal: KernelError | null = null;
      try {
        for (let reads = 0; reads < MOST_READS && (await this.#read(watch, matches)); reads += 1);
      } catch (error) {
        if (!isOnlyOfThis(error)) throw error;
        // The ledger is busy, for example: the next look asks again.
        if (error.retry !== "safe") refusal = error;
      }
      if (matches.length > 0) await this.#tell(watch, matches);
      if (refusal === null) continue;
      // One output that cannot be read is no reason to end the run. The model hears that nobody watches it any more.
      this.#watches.delete(watch.jobId);
      const why = this.#options.redact(refusal.message);
      const text = `[job ${watch.jobId} is not watched any more, because its output cannot be read: ${why}]`;
      await this.#send(watch.jobId, `gone/${watch.offset}`, text);
    }
  }

  /** One read, whose lines with a word go into `matches`. True when there is more to read at once. */
  async #read(watch: Watch, matches: string[]): Promise<boolean> {
    const output = await this.#options.kernel.call("jobs.read", {
      job_id: watch.jobId,
      offset: watch.offset,
      limit: READ_BYTES,
    });
    const data = Buffer.from(output.data_hex, "hex");
    const isLast = output.job.state !== "running" && output.offset + data.length >= output.total;
    // Whole lines only: the rest of a line waits for its end, or for the end of the job. A line longer than one read is cut there.
    const lastLineFeed = data.lastIndexOf(LINE_FEED) + 1;
    const isLong = lastLineFeed === 0 && data.length === READ_BYTES;
    const cut = isLast ? data.length : isLong ? wholeLetters(data) : lastLineFeed;
    const lines = data.subarray(0, cut).toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    watch.offset = output.offset + cut;
    for (const line of lines) {
      const folded = line.toLowerCase();
      if (watch.words.some((word) => folded.includes(word.toLowerCase())))
        matches.push(line.replace(/\r$/, ""));
    }
    if (isLast) this.#watches.delete(watch.jobId);
    return !isLast && cut > 0 && data.length === READ_BYTES;
  }

  async #tell(watch: Watch, matches: readonly string[]): Promise<void> {
    const now = this.#options.now();
    while (this.#deliveries.length > 0 && now - (this.#deliveries[0] ?? now) >= MINUTE_MS) {
      this.#deliveries.shift();
    }
    if (this.#deliveries.length >= WATCH_DELIVERIES_A_MINUTE) {
      watch.counted += matches.length;
      return;
    }
    const shown = matches.slice(0, WATCH_LINES_AT_ONCE);
    watch.counted += matches.length - shown.length;
    const note =
      watch.counted === 0
        ? ""
        : `\n${watch.counted} more lines with these words were not given: at most ${WATCH_LINES_AT_ONCE} lines at once and ${WATCH_DELIVERIES_A_MINUTE} times a minute`;
    watch.counted = 0;
    this.#deliveries.push(now);
    const body = shown.map((line) => this.#options.redact(line)).join("\n");
    const text = `[job ${watch.jobId} printed lines with ${watch.words.join(", ")}]\n${body}${note}`;
    await this.#send(watch.jobId, String(watch.offset), text);
  }

  async #send(jobId: string, at: string, text: string): Promise<void> {
    const { runId, enqueue } = this.#options;
    const about = { kind: "watch", run_id: runId, job_id: jobId, text };
    await enqueue(`watch/${runId}/${jobId}/${at}`, about);
  }
}

/** The kernel has answered, and has refused this one question. Anything else is about the kernel, and ends the run as it does everywhere. */
const isOnlyOfThis = (error: unknown): error is KernelError =>
  error instanceof KernelError && error.outcome === "answered";

/** Up to the last whole letter: the read has cut the one after it. */
function wholeLetters(data: Buffer): number {
  let lead = data.length - 1;
  while (lead > data.length - 4 && ((data[lead] ?? 0) & 0xc0) === 0x80) lead -= 1;
  const first = data[lead] ?? 0;
  const size = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
  return lead + size > data.length ? lead : data.length;
}
