/**
 * The numbers of `/metrics` that the record holds and not the web program (plan §15): turns, times and speeds out of the spans of the runs,
 * the changes of the harness, and the memory of this computer. Anybody at this computer may ask for them, as often as they like, so one
 * reading serves everybody for a while, two at once share one, and no question starts a kernel: without one the last reading stands.
 *
 * What has `_total`, `_sum` or `_count` in its name is counted since this program was first asked, with the week before it. It never
 * falls, as whoever reads such a number expects: a run that is older than a week stays in it.
 */
import type { ChangeCount, LastCall, RecordedNumbers } from "@harness/bff";
import { contractSchemas, KernelClient, type MethodResults } from "@harness/protocol";
import { metricsOf, metricsOfRuns, type TraceMetrics } from "@harness/runtime";
import { spansOf } from "../work/spans.ts";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** So long one reading serves everybody. */
const FRESH_MS = 30_000;
/** A call can end while the record is read. One that ends later than this has a wrong time. */
const AHEAD_MS = 60_000;
/** Whoever collects numbers waits ten seconds. A first reading of many runs can take longer: then it is there for the next question. */
const PATIENCE_MS = 5_000;
/** Of the week before this program so many runs are read, the newest. */
const MOST_BEFORE = 200;
const PAGE = 100;
/** A program writes the last spans of its run when the kernel has the end of it already. So long after the end they are looked for. */
const LAST_SPANS_MS = 60_000;
/** Of the changes of the harness so many are looked at, the newest. */
const MOST_CHANGES = 1_000;

type Reads = Pick<KernelClient, "call" | "close">;

interface Settings {
  readonly open: () => Promise<Reads>;
  readonly now?: () => number;
  readonly patienceMs?: number;
  readonly mostBefore?: number;
}

/** What only grows. */
interface Counts {
  readonly turns: number;
  readonly ttft: TraceMetrics["harness_llm_ttft_seconds"];
  readonly tps: TraceMetrics["harness_llm_decode_tps"];
}

const NONE: Counts = { turns: 0, ttft: { count: 0, sum: 0 }, tps: { count: 0, sum: 0 } };

type Run = Pick<
  MethodResults["run.list"]["runs"][number],
  "run_id" | "project_id" | "created_at" | "updated_at" | "state"
>;
interface Read {
  readonly run: Run;
  readonly metrics: TraceMetrics;
  /** The newest call of each model in this run. */
  readonly calls: readonly LastCall[];
}

export class RecordNumbers {
  readonly #open: () => Promise<Reads>;
  readonly #now: () => number;
  readonly #patienceMs: number;
  readonly #mostBefore: number;
  /** The beginning of what is counted, and whether there were more runs before this program than it reads. */
  #first: { readonly since: number; isCut: boolean } | null = null;
  /** Every run that was met once. The list of the kernel has the newest first, so it is read down to the first of these. */
  readonly #met = new Set<string>();
  /** Runs that go on, or have ended only now. Their spans are read again each time. */
  readonly #going = new Map<string, Read>();
  /** Runs that have ended, until they are older than a week: for the means. Their spans do not change any more. */
  readonly #ended = new Map<string, Read>();
  /** The sums of the runs that have ended, also of those that are older. */
  #settled = NONE;
  #last: RecordedNumbers | null = null;
  #readAt = Number.NEGATIVE_INFINITY;
  #reading: Promise<void> | null = null;

  constructor({
    open,
    now = Date.now,
    patienceMs = PATIENCE_MS,
    mostBefore = MOST_BEFORE,
  }: Settings) {
    this.#open = open;
    this.#now = now;
    this.#patienceMs = patienceMs;
    this.#mostBefore = mostBefore;
  }

  /** The newest reading, or null when there has not been any. */
  async read(): Promise<RecordedNumbers | null> {
    // Also a clock that was set back ends the time of a reading.
    const isFresh = Math.abs(this.#now() - this.#readAt) < FRESH_MS;
    if (this.#reading === null && !isFresh) {
      this.#reading = this.#readNow()
        // intentionally ignored: no kernel works, or it has gone. The last reading stands, and it has its time in it
        .catch(() => undefined)
        .finally(() => {
          this.#readAt = this.#now();
          this.#reading = null;
        });
    }
    if (this.#reading !== null) await soon(this.#reading, this.#patienceMs);
    return this.#last;
  }

  async #readNow(): Promise<void> {
    const system = await this.#open();
    try {
      const at = this.#now();
      await this.#readRuns(system, at);
      const { machine } = await system.call("kernel.resource_status", {});
      const free = machine.memory_free_percent;
      const { providers } = await system.call("provider.now", {});
      this.#last = {
        ...this.#spanNumbers(at),
        read_at: at,
        changes: await changesOf(system),
        ram_pressure: free === null ? null : (100 - free) / 100,
        queue_depth: providers.reduce((sum, { waiting }) => sum + waiting, 0),
      };
    } finally {
      system.close();
    }
  }

  async #readRuns(system: Reads, at: number): Promise<void> {
    const before = this.#first;
    const first = before ?? { since: at - WEEK, isCut: false };
    const since = new Date(first.since).toISOString();
    const unmet: Run[] = [];
    for (let cursor: string | null = null; ; ) {
      const page: MethodResults["run.list"] = await system.call("run.list", {
        ...{ since, limit: PAGE },
        ...(cursor === null ? {} : { cursor }),
      });
      const known = page.runs.findIndex(({ run_id }) => this.#met.has(run_id));
      unmet.push(...(known === -1 ? page.runs : page.runs.slice(0, known)));
      cursor = page.next_cursor;
      if (before === null && unmet.length >= this.#mostBefore) {
        first.isCut = unmet.length > this.#mostBefore || cursor !== null;
        unmet.length = this.#mostBefore;
        break;
      }
      if (known !== -1 || cursor === null) break;
    }
    // The oldest first: when the kernel goes away in the middle, the next reading goes on after the last run that was read.
    for (const run of unmet.reverse()) {
      await this.#readRun(system, run, at);
      this.#first = first;
      this.#met.add(run.run_id);
    }
    this.#first = first;
    const isNew = new Set(unmet.map(({ run_id }) => run_id));
    for (const { run } of [...this.#going.values()]) {
      if (isNew.has(run.run_id)) continue;
      const { state, updated_at } = await system.call("run.get", { run_id: run.run_id });
      await this.#readRun(system, { ...run, state, updated_at }, at);
    }
  }

  /** The state was read before the spans, so a run that ends meanwhile is read once more, and none is settled too early. */
  async #readRun(system: Reads, run: Run, at: number): Promise<void> {
    const { run_id, state, updated_at } = run;
    const spans = await spansOf(system, run_id);
    const metrics = metricsOf(
      spans.map(({ name, attributes }) => ({ name, attributes: asObject(attributes) })),
    );
    const calls = lastCallsOf(spans, Date.parse(run.created_at), at);
    const read: Read = { run, metrics, calls };
    const isOver = contractSchemas.TerminalState.safeParse(state).success;
    if (!isOver || Date.parse(updated_at) > at - LAST_SPANS_MS) {
      this.#going.set(run_id, read);
      return;
    }
    this.#going.delete(run_id);
    this.#ended.set(run_id, read);
    this.#settled = added(this.#settled, read);
  }

  #spanNumbers(
    at: number,
  ): Omit<RecordedNumbers, "read_at" | "changes" | "ram_pressure" | "queue_depth"> {
    const isYoung = ({ run }: Read) => Date.parse(run.created_at) >= at - WEEK;
    for (const [id, read] of this.#ended) if (!isYoung(read)) this.#ended.delete(id);
    const open = [...this.#going.values()];
    const { turns, ttft, tps } = open.reduce(added, this.#settled);
    const lately = metricsOfRuns(
      [...this.#ended.values(), ...open].filter(isYoung).map(({ metrics }) => metrics),
    );
    const { since, isCut } = this.#first ?? { since: at - WEEK, isCut: false };
    const newest = new Map<string, LastCall>();
    // Only a call of the last day counts as today: an older one is "not measured" for the monitor.
    for (const { calls } of [...this.#ended.values(), ...open])
      for (const call of calls)
        if (call.ended_ms >= at - DAY && call.ended_ms <= at + AHEAD_MS) keepNewest(newest, call);
    return {
      since,
      most_before: isCut ? this.#mostBefore : null,
      runs: this.#met.size,
      turns: turns === 0 ? null : turns,
      ttft: ttft.count === 0 ? null : ttft,
      tps: tps.count === 0 ? null : tps,
      mape: lately.harness_tokenizer_mape_ratio,
      recall: lately.harness_compaction_recall_ratio,
      last_calls: [...newest.values()].sort((a, b) => b.ended_ms - a.ended_ms),
    };
  }
}

const added = (counts: Counts, { metrics }: Read): Counts => {
  const { harness_llm_ttft_seconds: ttft, harness_llm_decode_tps: tps } = metrics;
  return {
    turns: counts.turns + metrics.harness_turns_total,
    ttft: { count: counts.ttft.count + ttft.count, sum: counts.ttft.sum + ttft.sum },
    tps: { count: counts.tps.count + tps.count, sum: counts.tps.sum + tps.sum },
  };
};

/**
 * The newest call of each model in one run. The spans count from the start of the run, so a call ends at its start plus its end. A run
 * without a start time has no time for its calls, and they are left out. So is a call that ends in the future: the program of the run writes
 * the times, and one such time would hide every true call after it.
 */
function lastCallsOf(
  spans: MethodResults["ledger.query_trace"],
  createdMs: number,
  at: number,
): LastCall[] {
  const newest = new Map<string, LastCall>();
  if (Number.isNaN(createdMs)) return [];
  for (const { name, end_ns, attributes } of spans) {
    if (name !== "harness.llm.call") continue;
    const { provider_id, model_id, ttft_ms, decode_tps } = asObject(attributes);
    if (typeof provider_id !== "string" || typeof model_id !== "string") continue;
    const ended_ms = createdMs + end_ns / 1_000_000;
    if (ended_ms > at + AHEAD_MS) continue;
    keepNewest(newest, {
      provider_id,
      model_id,
      ended_ms,
      ttft_ms: typeof ttft_ms === "number" ? ttft_ms : null,
      decode_tps: typeof decode_tps === "number" ? decode_tps : null,
    });
  }
  return [...newest.values()];
}

/** Keeps the call of a model that ended last. */
function keepNewest(newest: Map<string, LastCall>, call: LastCall): void {
  const key = `${call.provider_id}\n${call.model_id}`;
  const had = newest.get(key);
  if (had === undefined || had.ended_ms < call.ended_ms) newest.set(key, call);
}

/** How many changes of the harness stand where, by the ring of what they change. */
async function changesOf(system: Reads): Promise<RecordedNumbers["changes"]> {
  const counts = new Map<string, ChangeCount>();
  const count = (ring: string, verdict: string): void => {
    const key = `${ring} ${verdict}`;
    counts.set(key, { ring, verdict, count: (counts.get(key)?.count ?? 0) + 1 });
  };
  let seen = 0;
  for (let cursor: string | null = null; ; ) {
    const page: MethodResults["promotion.candidates"] = await system.call("promotion.candidates", {
      limit: PAGE,
      cursor,
    });
    for (const { candidate } of page.items) count(candidate.trust_ring, candidate.status);
    // Of a change whose rows cannot be read nobody knows the ring.
    for (const { status } of page.unreadable) count("unknown", status);
    seen += page.items.length + page.unreadable.length;
    cursor = page.next_cursor;
    if (cursor === null) return { items: [...counts.values()], newest: null };
    if (seen >= MOST_CHANGES) return { items: [...counts.values()], newest: seen };
  }
}

/** Waits for something, and not longer than this. */
async function soon(job: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((done) => {
    timer = setTimeout(done, ms);
  });
  await Promise.race([job, late]).finally(() => clearTimeout(timer));
}

/** A span whose attributes are no object has none of the numbers. */
const asObject = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The numbers of the home of this person. A question for numbers starts no kernel, so this is no `KernelDoor`. */
export const recordNumbers = (appHome: string): RecordNumbers =>
  new RecordNumbers({ open: () => KernelClient.connect({ appHome, as: "system" }) });
