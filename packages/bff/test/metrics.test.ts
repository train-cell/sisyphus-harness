/** The text of `GET /metrics` (plan §15): what a program that collects numbers reads, line by line. */
import { describe, expect, it } from "vitest";
import { Metrics, type RecordedNumbers } from "../src/metrics.ts";

const NUMBERS: RecordedNumbers = {
  read_at: Date.UTC(2026, 11, 26, 8, 0, 0, 500),
  since: Date.UTC(2026, 11, 19, 8),
  most_before: null,
  runs: 3,
  turns: 12,
  ttft: { count: 11, sum: 3.5 },
  tps: { count: 10, sum: 412.25 },
  mape: { mean: 0.031, runs: 3 },
  recall: { mean: 1, runs: 1 },
  changes: {
    items: [
      { ring: "ring_1", verdict: "rejected", count: 4 },
      { ring: "ring_2a", verdict: "promoted", count: 1 },
    ],
    newest: null,
  },
  last_calls: [],
  queue_depth: 2,
  ram_pressure: 0.37,
};

/** The text as a program reads it: the kind and the words of each name, and each value under its whole name. */
function readAs(body: string) {
  const kinds = new Map<string, string>();
  const helps = new Map<string, string>();
  const values = new Map<string, number>();
  for (const line of body.trimEnd().split("\n")) {
    const [, word = "", name = "", rest = ""] = /^# (HELP|TYPE) (\S+) (.+)$/.exec(line) ?? [];
    if (word !== "") {
      const into = word === "HELP" ? helps : kinds;
      expect(into.has(name), line).toBe(false);
      into.set(name, rest);
      continue;
    }
    const sample =
      /^([a-z_]+)(?:\{[a-z]+="[^"\\]*"(?:,[a-z]+="[^"\\]*")*\})? (-?\d+(?:\.\d+)?)$/.exec(line);
    expect(sample, line).not.toBeNull();
    const base = (sample?.[1] ?? "").replace(/_(?:sum|count)$/, "");
    expect(kinds.has(sample?.[1] ?? "") || kinds.get(base) === "summary", line).toBe(true);
    values.set(line.slice(0, line.lastIndexOf(" ")), Number(sample?.[2]));
  }
  return { kinds, helps, values };
}

describe("the text of the numbers", () => {
  it("has the names of the plan, and a count only where the number never falls", () => {
    const { kinds, values } = readAs(new Metrics().render(0, NUMBERS));
    expect(
      Object.fromEntries([...kinds].filter(([name]) => !name.startsWith("harness_web_"))),
    ).toEqual({
      harness_turns_total: "counter",
      harness_llm_ttft_seconds: "summary",
      harness_llm_decode_tps: "summary",
      harness_tokenizer_mape_ratio: "gauge",
      harness_compaction_recall_ratio: "gauge",
      // A change moves from one place to the next, so what stands in one of them can fall.
      harness_evolution_candidates_total: "gauge",
      harness_host_ram_pressure_ratio: "gauge",
      harness_inference_queue_depth: "gauge",
    });
    expect(values.get("harness_inference_queue_depth")).toBe(2);
    expect(values.get("harness_turns_total")).toBe(12);
    expect(values.get("harness_llm_ttft_seconds_sum")).toBe(3.5);
    expect(values.get("harness_llm_decode_tps_count")).toBe(10);
    expect(values.get('harness_evolution_candidates_total{ring="ring_1",verdict="rejected"}')).toBe(
      4,
    );
    expect(values.get("harness_web_record_read_timestamp_seconds")).toBe(NUMBERS.read_at / 1_000);
  });

  it("says in the words of each count when only the newest runs before it are in it, and else nothing of it", () => {
    const counts = ["harness_turns_total", "harness_llm_ttft_seconds", "harness_llm_decode_tps"];
    const whole = readAs(new Metrics().render(0, NUMBERS)).helps;
    const cut = readAs(new Metrics().render(0, { ...NUMBERS, most_before: 200 })).helps;
    for (const name of counts) {
      expect(whole.get(name)).toMatch(/ of the runs since 2026-12-19T08:00:00\.000Z\.$/);
      expect(cut.get(name)).toContain("only the newest 200 of them are counted");
    }
    const { changes } = NUMBERS;
    const more = new Metrics().render(0, { ...NUMBERS, changes: { ...changes, newest: 1000 } });
    expect(readAs(more).helps.get("harness_evolution_candidates_total")).toContain(
      "the newest 1000",
    );
  });

  it("writes nothing for a number that nobody measured", () => {
    const nothing = {
      ...{
        turns: null,
        ttft: null,
        tps: null,
        mape: null,
        recall: null,
        ram_pressure: null,
        queue_depth: null,
      },
      changes: { items: [], newest: null },
    };
    const { kinds } = readAs(new Metrics().render(0, { ...NUMBERS, ...nothing }));
    expect([...kinds.keys()].filter((name) => !name.startsWith("harness_web_"))).toEqual([]);
    expect(new Metrics().render(0)).not.toContain("harness_web_record");
  });
});
