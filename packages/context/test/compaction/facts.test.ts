/** Which failures are still open, and what of them a summary has to keep (plan H6). */
import { describe, expect, it } from "vitest";
import { openFailures } from "../../src/compaction/facts.ts";
import { calls, result } from "../support/session.ts";

const failed = (text: string) =>
  openFailures([calls("c", "bash", { command: "make" }), result("c", "bash", text, true)])[0]
    ?.required;

describe("a failure", () => {
  it.each([
    ["src/totals.py:42: AssertionError", ["AssertionError", "src/totals.py:42"]],
    ["at /Users/example/έργο/a.test.ts:7:3", ["/Users/example/έργο/a.test.ts:7"]],
    ["error[E0308]: x\n --> src/lib.rs:10:5", ["error[E0308]", "src/lib.rs:10"]],
    ["at 10:30 nothing worked, see http://localhost:80", []],
  ])("in %s has to keep %s", (text, required) => {
    expect(failed(text)).toEqual(required);
  });

  it("is read in time that grows with its text, whatever stands in it", () => {
    for (const piece of ["a.", "a/", "a", "a-", "a.b/", "A", "FAIL ", ".a:"]) {
      const began = performance.now();
      failed(piece.repeat(400_000 / piece.length));
      expect(performance.now() - began, piece).toBeLessThan(1_000);
    }
  });
});
