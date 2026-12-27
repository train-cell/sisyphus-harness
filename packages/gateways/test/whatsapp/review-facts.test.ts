/**
 * The facts of a change card (plan §13, function 4): a regression check that was not needed is not a check that was not measured. The two
 * are said in two different sentences, in English and in Greek. A card has both languages, one block each.
 */
import { describe, expect, it } from "vitest";
import { type ChangeFacts, cardOf, type NextStep } from "../../src/whatsapp/review.ts";

const FACTS: ChangeFacts = {
  candidate_id: "cand-facts",
  artifact_id: "artifact-facts",
  ring: "ring_1",
  kind: { en: "skill", el: "skill" },
  summary: "a skill that the owner can read",
  status: "awaiting_approval",
  candidate_sha256: "0".repeat(64),
  baseline_sha256: null,
  decides: "owner",
  regression: null,
  // The critic, the cost and the saving are measured, so the only line that can say "not measured" is the regression line.
  critic: "approve",
  trial_cost_usd: 0.25,
  saving_30d_usd: 1.5,
};

const NEXT: NextStep = { at: "phone", code: "ABCD-2345" };

describe("the regression line of a change card", () => {
  it("a regression check that was not needed is said as not needed, in both languages, and never as not measured", () => {
    const card = cardOf("SIS-1", { ...FACTS, regression: "not_needed" }, NEXT);
    expect(card).toContain("regression suite not needed for this change");
    expect(card).toContain("σουίτα παλινδρόμησης δεν χρειάζεται για αυτή την αλλαγή");
    expect(card).not.toContain("not measured");
    expect(card).not.toContain("δεν έχει μετρηθεί");
  });

  it("a regression check that is still open is said as not measured, in both languages, and never as not needed", () => {
    const card = cardOf("SIS-1", { ...FACTS, regression: "open" }, NEXT);
    expect(card).toContain("regression suite not measured");
    expect(card).toContain("σουίτα παλινδρόμησης δεν έχει μετρηθεί");
    expect(card).not.toContain("not needed");
    expect(card).not.toContain("δεν χρειάζεται");
  });
});
