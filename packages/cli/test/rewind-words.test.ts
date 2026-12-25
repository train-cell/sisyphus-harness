/** What `rewind` says about a plan, for 0, 1 and 2 of each kind of thing it may find: no sentence may be wrong for a count. */

import type { Plan } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { summaryOf } from "../src/commands/rewind.ts";

const TARGET = { session: "session-1", run: "run-1" };
const action = (path: string, back: boolean) => ({
  path,
  to: back ? { kind: "file" as const, sha256: "a".repeat(64), mode: 0o644, bytes: 1 } : null,
  now: null,
});
const plan = (over: Partial<Plan>): Plan => ({
  target: TARGET,
  actions: [],
  kept: [],
  unknown: [],
  ...over,
});

describe("what rewind says about a plan", () => {
  it("says nothing to bring back when there is nothing", () => {
    expect(summaryOf(plan({}))).toBe("nothing to bring back");
  });

  it("names a command whose changes nobody knows, and not a file", () => {
    expect(summaryOf(plan({ unknown: [{ path: ".", why: "x" }] }))).toBe(
      "1 command whose changes nobody knows",
    );
    expect(
      summaryOf(
        plan({
          unknown: [
            { path: ".", why: "x" },
            { path: ".", why: "y" },
          ],
        }),
      ),
    ).toBe("2 commands whose changes nobody knows");
  });

  it("names a file that is not touched, with its state unknown", () => {
    expect(summaryOf(plan({ unknown: [{ path: "a.txt", why: "x" }] }))).toBe(
      "1 file not touched, state unknown",
    );
    expect(
      summaryOf(
        plan({
          unknown: [
            { path: "a.txt", why: "x" },
            { path: "b.txt", why: "y" },
          ],
        }),
      ),
    ).toBe("2 files not touched, state unknown");
  });

  it("counts back, taken away and kept files, each only when there are some", () => {
    expect(summaryOf(plan({ actions: [action("a.txt", true)] }))).toBe("1 file back");
    expect(summaryOf(plan({ actions: [action("a.txt", true), action("n.txt", false)] }))).toBe(
      "1 file back, 1 file taken away",
    );
    expect(summaryOf(plan({ kept: [{ path: "a.txt", why: "x" }] }))).toBe(
      "1 file kept: changed by a person",
    );
    expect(
      summaryOf(
        plan({
          actions: [action("a.txt", true), action("b.txt", true)],
          kept: [{ path: "c.txt", why: "x" }],
          unknown: [{ path: ".", why: "x" }],
        }),
      ),
    ).toBe("2 files back, 1 file kept: changed by a person, 1 command whose changes nobody knows");
  });
});
