/** Who gives a part to an external worker (plan §8.6): a person, and never the split of a model. A whole task with it: `packages/cli/test/external-team.test.ts`. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardsOf } from "../../src/modes/split.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "μέρη-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const cards = (...parts: readonly unknown[]) =>
  cardsOf(parts, {
    project: { project_id: "p", root, display_name: "Έργο" },
    editable_scope: ["."],
  });

describe("who gives a part to an external worker", () => {
  it("is never a model: the word is dropped from its split", async () => {
    const [found] = await cards({ id: "a", goal: "α", scope: ["a"], by: "claude" });
    expect(found).toMatchObject({ id: "a", goal: "α", scope: ["a"] });
    expect(found).not.toHaveProperty("by");
  });
});

describe("the words of a part", () => {
  it("have to fit in one line of the record, in any language", async () => {
    // The same number of letters: each Greek one takes two bytes there.
    await expect(cards({ goal: "a".repeat(40_000) })).resolves.toHaveLength(1);
    await expect(cards({ goal: "α" }, { goal: "ω".repeat(40_000) })).rejects.toThrow(
      "part 2 is too long",
    );
  });
});
