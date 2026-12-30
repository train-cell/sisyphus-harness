/** Sentences that say no more than somebody knows, and the way on that really works. No kernel and no model: only the words. */
import { BRAND } from "@harness/protocol";
import { type CostRow, costReport } from "@harness/router";
import { describe, expect, it } from "vitest";
import type { Language } from "../src/history/language.ts";
import { saysOf } from "../src/plugins/add-gate.ts";
import { costsText } from "../src/show/costs.ts";
import { nextStep } from "../src/show/ended.ts";
import { plainLook } from "../src/show/look.ts";
import { KNOWN_FLAGS } from "../src/work/flags.ts";

describe("what a person reads", () => {
  it.each(["en", "el"] as const)(
    "sends nobody to resume a run that has ended without a word about its last action: %s",
    (language) => {
      const step = nextStep("effect_unknown", language) ?? "";
      expect(step).toContain(`${BRAND.command} run --continue`);
      expect(step).not.toContain(`${BRAND.command} resume`);
    },
  );

  it("gives no price of a finished task when nobody can know it", () => {
    const row = (isVerified: boolean): CostRow => ({
      ...{ taskClass: "question", isVerified, wallMs: 1 },
      ...{ inputFresh: 1, inputCached: 0, output: 1, usd: 0.5 },
    });
    const said = (rows: readonly CostRow[]) =>
      costsText(
        {
          ...{ since: "2026-12-01", isWhole: true, at_most_tokens: 0, later_day: null, adds: null },
          ...{
            report: costReport(rows, 0.5),
            shared: { tokens: 10, usd: 0.5 },
            limits: [],
            keys: [],
          },
        },
        plainLook(200, "en"),
      );
    expect(said([row(false)])).toContain("Work that belongs to no single task: 10 tokens");
    expect(said([row(false)])).not.toContain("With it a finished task costs");
    expect(said([row(true)])).toContain("With it a finished task costs $1.0000.");
  });

  it("tells of a new plugin in the language of whoever adds it", () => {
    const says = (language: Language) =>
      saysOf({
        version: { manifest: { artifact_id: "toolpack-a" } },
        ...{ pin: "abc", license: "MIT", rights: ["fs_read"], from: null, language },
      } as unknown as Parameters<typeof saysOf>[0]);
    expect(says("en").change).toBe(
      "Adds toolpack-a. It asks for these rights, and no others: fs_read.",
    );
    expect(says("el").change).toMatch(/^Προσθέτει το toolpack-a\..*: fs_read\.$/u);
    expect(says("el").weakness).toMatch(/άδεια MIT/u);
  });

  it("says of no switch any more that it has no effect, because each of them has one", () => {
    const empty = KNOWN_FLAGS.filter(({ what }) => /no effect|is meant to/.test(what));
    expect(empty.map(({ flag_id }) => flag_id)).toEqual([]);
  });
});
