/**
 * What the server counts, for `GET /metrics` on this computer (plan Appendix C "Metrics"). The counts are by route group and by status, by
 * refusal code, and by how many runs were begun. Nothing of a name, a path or a text is in them: a label is a group of the table or a code.
 */

/** How many changes of the harness stand in one place. The words are those of the record. */
export interface ChangeCount {
  readonly ring: string;
  readonly verdict: string;
  readonly count: number;
}

interface Measured {
  readonly count: number;
  readonly sum: number;
}
interface Mean {
  readonly mean: number;
  readonly runs: number;
}

/**
 * The newest call of one model of the day, with what the call measured. A number that the call did not measure is null: a call with one
 * piece has no speed. The names of the model and of its provider are the owner's; they stand on the page and in no label of `/metrics`.
 */
export interface LastCall {
  readonly provider_id: string;
  readonly model_id: string;
  /** When the call ended, in milliseconds since 1970. */
  readonly ended_ms: number;
  /** Milliseconds from the request to the first piece of the answer, or null. */
  readonly ttft_ms: number | null;
  /** Tokens per second from the first piece to the last, or null. */
  readonly decode_tps: number | null;
}

/**
 * The numbers that the record of the kernel holds and this server does not (plan §15). The program that starts the server reads them. A
 * number that nobody measured is null, and is not written.
 */
export interface RecordedNumbers {
  /** When they were read, in milliseconds since 1970. */
  readonly read_at: number;
  /** The beginning of what is counted: runs that are younger. */
  readonly since: number;
  /** Set when there were more runs before this program than it reads: so many of them are in the numbers, the newest. */
  readonly most_before: number | null;
  readonly runs: number;
  readonly turns: number | null;
  readonly ttft: Measured | null;
  readonly tps: Measured | null;
  readonly mape: Mean | null;
  readonly recall: Mean | null;
  /** The newest call of each model that was made in the last 24 hours. A model that nobody called in that time has none. */
  readonly last_calls: readonly LastCall[];
  /** `newest`: only so many changes were looked at, because there are more. */
  readonly changes: { readonly items: readonly ChangeCount[]; readonly newest: number | null };
  /** The part of the memory of this computer that is in use, from 0 to 1. */
  readonly ram_pressure: number | null;
  /** How many requests to models wait for the first piece of their answer, over all providers. Null when the kernel did not say. */
  readonly queue_depth: number | null;
}

type Kind = "counter" | "gauge" | "summary";

/** One number with its two lines above it, or nothing when nobody measured it. */
const numberOf = (
  name: string,
  kind: Kind,
  help: string,
  values: readonly (readonly [end: string, value: number])[],
): string[] =>
  values.length === 0
    ? []
    : [
        `# HELP ${name} ${help}`,
        `# TYPE ${name} ${kind}`,
        ...values.map(([end, value]) => `${name}${end} ${value}`),
      ];

const LATELY = "the mean over the runs of the last 7 days that measured it.";

/** The lines of the numbers of the record. What every line says about the runs stays the same for as long as this server works. */
export function recordLines(numbers: RecordedNumbers): string[] {
  const { since, most_before, runs, turns, ttft, tps, mape, recall, changes } = numbers;
  const { ram_pressure, queue_depth } = numbers;
  const cut =
    most_before === null
      ? ""
      : ` There were more runs before this program was first asked: only the newest ${most_before} of them are counted.`;
  const counted = `of the runs since ${new Date(since).toISOString()}.${cut}`;
  const one = (value: number | null) => (value === null ? [] : [["", value] as const]);
  const both = (value: Measured | null) =>
    value === null ? [] : [["_sum", value.sum] as const, ["_count", value.count] as const];
  const part =
    changes.newest === null
      ? ""
      : ` There are more: these are the newest ${changes.newest} of them.`;
  return [
    ...numberOf("harness_turns_total", "counter", `Turns ${counted}`, one(turns)),
    ...numberOf(
      "harness_llm_ttft_seconds",
      "summary",
      `Time to the first piece of a model call that measured it, ${counted}`,
      both(ttft),
    ),
    ...numberOf(
      "harness_llm_decode_tps",
      "summary",
      `Tokens per second of a model call that measured them, ${counted}`,
      both(tps),
    ),
    ...numberOf(
      "harness_tokenizer_mape_ratio",
      "gauge",
      `Error of the counted prompt against the count of the provider, ${LATELY}`,
      one(mape?.mean ?? null),
    ),
    ...numberOf(
      "harness_compaction_recall_ratio",
      "gauge",
      `Share of the compactions after which the pinned fields were still there, ${LATELY}`,
      one(recall?.mean ?? null),
    ),
    ...numberOf(
      "harness_evolution_candidates_total",
      "gauge",
      `Changes of the harness by the ring of what they change and by where they stand now.${part}`,
      changes.items.map(
        ({ ring, verdict, count }) => [`{ring="${ring}",verdict="${verdict}"}`, count] as const,
      ),
    ),
    ...numberOf(
      "harness_host_ram_pressure_ratio",
      "gauge",
      "Part of the memory of this computer that is in use.",
      one(ram_pressure),
    ),
    ...numberOf(
      "harness_inference_queue_depth",
      "gauge",
      "Requests to models that wait for the first piece of their answer: behind others in front of the server, or while the model still reads.",
      one(queue_depth),
    ),
    ...numberOf(
      "harness_web_record_runs_total",
      "counter",
      `Runs that the numbers above were read from, ${counted}`,
      one(runs),
    ),
    ...numberOf(
      "harness_web_record_read_timestamp_seconds",
      "gauge",
      "When the numbers above were read. One reading serves everybody for half a minute, and it stands while no kernel works.",
      one(numbers.read_at / 1_000),
    ),
  ];
}

export class Metrics {
  readonly #requests = new Map<string, number>();
  readonly #refusals = new Map<string, number>();
  #runs = 0;

  request(group: string, status: number): void {
    const key = `${group} ${status}`;
    this.#requests.set(key, (this.#requests.get(key) ?? 0) + 1);
  }

  refused(code: string): void {
    this.#refusals.set(code, (this.#refusals.get(code) ?? 0) + 1);
  }

  run(): void {
    this.#runs += 1;
  }

  /** The text in the Prometheus format. `streams` is how many are open now. */
  render(streams: number, recorded: RecordedNumbers | null = null): string {
    const lines = [
      "# TYPE harness_web_requests_total counter",
      ...[...this.#requests].map(([key, value]) => {
        const [group = "other", status = "0"] = key.split(" ");
        return `harness_web_requests_total{group="${group}",status="${status}"} ${value}`;
      }),
      "# TYPE harness_web_refusals_total counter",
      ...[...this.#refusals].map(
        ([code, value]) => `harness_web_refusals_total{code="${code}"} ${value}`,
      ),
      "# TYPE harness_web_open_streams gauge",
      `harness_web_open_streams ${streams}`,
      "# TYPE harness_web_runs_begun_total counter",
      `harness_web_runs_begun_total ${this.#runs}`,
      ...(recorded === null ? [] : recordLines(recorded)),
    ];
    return `${lines.join("\n")}\n`;
  }
}
