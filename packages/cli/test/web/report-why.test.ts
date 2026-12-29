/** Why the report of a change does not fit any more, on a Greek page (plan §10.8 step 10). The sentences are the engine's own, so they are looked up in it. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const WHY = "../../../../apps/web/src/studio/learn/report-why.ts";
const { whyInGreek } = (await import(WHY)) as { whyInGreek(said: string): string };

/** What the engine says, a piece of it that stands in its code, and what the Greek page says. */
const KNOWN = [
  [
    "the gate has said something else since then",
    "the gate has said something else since then",
    "ο έλεγχος είπε κάτι άλλο από τότε",
  ],
  ["REPORT.md was changed", " was changed", "άλλαξε το REPORT.md"],
  [
    "the program has changed since then in 1 files",
    "the program has changed since then in ",
    "το πρόγραμμα άλλαξε από τότε σε 1 αρχείο",
  ],
  [
    "the program has changed since then in 12 files, also in packages/a.ts, packages/b.ts",
    ", also in ",
    "το πρόγραμμα άλλαξε από τότε σε 12 αρχεία, και στα packages/a.ts, packages/b.ts",
  ],
  ["it has ended: rejected", "it has ended: ", "είπες όχι στην αλλαγή"],
  ["it has ended: rolled_back", "it has ended: ", "πήρες πίσω την αλλαγή"],
  ["it has ended: superseded", "it has ended: ", "η αλλαγή έχει τελειώσει: superseded"],
  [
    "nobody has tried this change of the program here",
    "nobody has tried this change of the program here",
    "κανείς δεν δοκίμασε αυτή την αλλαγή εδώ",
  ],
  [
    "the commit 0a1b2c that it starts from is not in this repository any more",
    "that it starts from is not in this repository any more",
    "το commit 0a1b2c, από όπου ξεκινά, δεν υπάρχει πια σε αυτό το αποθετήριο",
  ],
  [
    "packages/a.ts is not what the change starts from",
    " is not what the change starts from",
    "το packages/a.ts δεν είναι αυτό από όπου ξεκινά η αλλαγή",
  ],
  ["the gate has said reject about it", "the gate has said ", "ο έλεγχος δεν δέχεται την αλλαγή"],
  [
    "there is no such bundle, or it is damaged",
    "there is no such bundle, or it is damaged",
    "ο φάκελος λείπει ή έχει χαλάσει",
  ],
] as const;

it.each(KNOWN)("%s", (said, piece, inGreek) => {
  const engine = new URL("../../../../python/harness_evolve/core/bundle.py", import.meta.url);
  expect(readFileSync(engine, "utf8")).toContain(piece);
  expect(whyInGreek(said)).toBe(inGreek);
});

it("a sentence that the page does not know stays as the engine has said it", () => {
  expect(whyInGreek("the disk is full")).toBe("the disk is full");
});
