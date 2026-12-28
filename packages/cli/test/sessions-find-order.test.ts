/** The order of the hits of `sessions find`: the newest first, whatever order the kernel gave them in (plan M1.9). */
import { describe, expect, it } from "vitest";
import { foldOf, newestFirst } from "../src/show/finding.ts";

describe("sessions find, the order of its hits", () => {
  it("puts the newest hit first, whatever order the kernel gave the hits in", () => {
    const given = [
      { session_id: "middle", created_at: "2026-12-27T10:00:00Z" },
      { session_id: "oldest", created_at: "2026-12-01T08:00:00Z" },
      { session_id: "newest", created_at: "2026-12-28T09:30:00Z" },
    ];
    expect(newestFirst(given).map(({ session_id }) => session_id)).toEqual([
      "newest",
      "middle",
      "oldest",
    ]);
    // The list that was given stays as it was.
    expect(given[0]?.session_id).toBe("middle");
  });

  it("does not care about accents, capitals or the final sigma", () => {
    expect(foldOf("Πρώτο")).toBe(foldOf("ΠΡΩΤΟ"));
    expect(foldOf("ΠΟΙΟΣ")).toBe(foldOf("ποιοσ"));
    expect(foldOf("Ταξίδι")).toBe("ταξιδι");
  });
});
