/**
 * A redaction mark (`[token removed]`, written by the kernel in place of a secret) is never cut in two: a part holds the whole mark or none of
 * it. The reader then sees the mark, and the mark is never half of a word on each side of a cut.
 */
import { describe, expect, it } from "vitest";
import { splitAnswer } from "../../src/core/split.ts";

const MARK = "[token removed]";

describe("splitAnswer and the redaction marks", () => {
  it("no part of an answer holds half of a mark, at any limit that fits the mark", () => {
    const text = `xx ${MARK} yy and a last word`;
    for (let most = MARK.length; most <= 40; most += 1) {
      const parts = splitAnswer(text, most);
      for (const part of parts) {
        const opens = part.includes("[token");
        const closes = part.includes("removed]");
        expect(opens, `limit ${most}: "${part}"`).toBe(closes);
      }
      expect(parts.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    }
  });
});
