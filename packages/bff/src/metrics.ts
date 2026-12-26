/**
 * What the server counts, for `GET /metrics` on this computer (plan Appendix C "Metrics"). The counts are by route group and by status, by
 * refusal code, and by how many runs were begun. Nothing of a name, a path or a text is in them: a label is a group of the table or a code.
 */

/**
 * The numbers of the spans of the runs of the last `days` days, made by the program that reads the kernel (plan §15). The same shape as
 * `RunsMetrics` of the runtime: a number that is null was measured by no run, and is not written.
 */
export interface SpanNumbers {
  readonly days: number;
  readonly runs: number;
  readonly harness_turns_total: number | null;
  readonly harness_llm_ttft_seconds: { readonly count: number; readonly sum: number } | null;
  readonly harness_llm_decode_tps: { readonly count: number; readonly sum: number } | null;
  readonly harness_tokenizer_mape_ratio: { readonly mean: number; readonly runs: number } | null;
  readonly harness_compaction_recall_ratio: { readonly mean: number; readonly runs: number } | null;
}

/** The lines of the span numbers. Each one is written only when a run measured it; a run that was not read is not counted. */
export function spanLines(numbers: SpanNumbers): string[] {
  const when = `of the runs of the last ${numbers.days} days, the ${numbers.runs} runs read`;
  const lines: string[] = [];
  if (numbers.harness_turns_total !== null)
    lines.push(
      `# HELP harness_turns_total Turns ${when}.`,
      "# TYPE harness_turns_total counter",
      `harness_turns_total ${numbers.harness_turns_total}`,
    );
  const summary = (
    name: string,
    help: string,
    measured: { readonly count: number; readonly sum: number } | null,
  ) => {
    if (measured === null) return;
    lines.push(
      `# HELP ${name} ${help} ${when}, over the ${measured.count} calls that measured it.`,
      `# TYPE ${name} summary`,
      `${name}_sum ${measured.sum}`,
      `${name}_count ${measured.count}`,
    );
  };
  summary(
    "harness_llm_ttft_seconds",
    "Time to the first piece of a model call, in seconds,",
    numbers.harness_llm_ttft_seconds,
  );
  summary(
    "harness_llm_decode_tps",
    "Decode speed of a model call, in tokens per second,",
    numbers.harness_llm_decode_tps,
  );
  const mean = (
    name: string,
    help: string,
    measured: { readonly mean: number; readonly runs: number } | null,
  ) => {
    if (measured === null) return;
    lines.push(
      `# HELP ${name} ${help} ${when}, the mean over the ${measured.runs} runs that measured it.`,
      `# TYPE ${name} gauge`,
      `${name} ${measured.mean}`,
    );
  };
  mean(
    "harness_tokenizer_mape_ratio",
    "Mean error of the counted prompt against the provider's count,",
    numbers.harness_tokenizer_mape_ratio,
  );
  mean(
    "harness_compaction_recall_ratio",
    "Share of the pinned fields that were still there after a compaction,",
    numbers.harness_compaction_recall_ratio,
  );
  return lines;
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
  render(streams: number, spans: SpanNumbers | null = null): string {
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
      ...(spans === null ? [] : spanLines(spans)),
    ];
    return `${lines.join("\n")}\n`;
  }
}
