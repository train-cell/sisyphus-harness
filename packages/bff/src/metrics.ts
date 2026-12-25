/**
 * What the server counts, for `GET /metrics` on this computer (plan Appendix C "Metrics"). The counts are by route group and by status, by
 * refusal code, and by how many runs were begun. Nothing of a name, a path or a text is in them: a label is a group of the table or a code.
 */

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
  render(streams: number): string {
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
    ];
    return `${lines.join("\n")}\n`;
  }
}
