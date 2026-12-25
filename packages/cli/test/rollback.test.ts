/** `rollback`: an earlier version of what the harness has learned, over the real kernel and its store (plan H12). */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Changes, RULE, ruleOf } from "./support/changes.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let changes: Changes;
let digests: string[] = [];

const run = (words: string[], around: Around = {}) => shop.cli(["rollback", ...words], around);
const file = () => changes.liveFile(RULE, "RULE.md");
const live = () => readFileSync(file(), "utf8");
const WORDS = ["ένα", "δύο", "τρία", "τέσσερα"];
const [ONE = "", , THREE = "", FOUR = ""] = WORDS.map((word) => ruleOf(word)["RULE.md"]);

/** Four versions that a person has taught, one after the other. A version that was never in use is none to go back to. */
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  for (const [index, word] of WORDS.entries())
    digests = [...digests, await changes.taught(`lesson-${index}`, RULE, ruleOf(word))];
});
afterAll(() => shop.close());

it("does not write over a change by hand", async () => {
  chmodSync(file(), 0o644);
  writeFileSync(file(), "δικό μου\n");
  const done = await run([RULE, "--yes"]);
  expect(live()).toBe("δικό μου\n");
  expect(done.exit).toBe(7);
  expect(`${done.out}${done.err}`).toMatch(/by hand|DRIFT/);
  writeFileSync(file(), FOUR);
});

it("asks first, and goes back to the version before or to a named one", async () => {
  const alone = await run([RULE]);
  expect([alone.exit, alone.err]).toEqual([3, expect.stringContaining("1.0.4")]);
  const answered = (line: string): Around => ({
    isTerminal: true,
    replies: [["Bring this version back?", line]],
  });
  const no = await run([RULE], answered(""));
  expect([no.exit, live()]).toEqual([3, FOUR]);
  const yes = await run([RULE, "--json"], answered("ναι"));
  expect([yes.exit, live()], yes.err).toEqual([0, THREE]);
  expect(yes.json()).toMatchObject({ outcome: "rolled_back", promoted_sha256: digests[3] });
  // What was taken back is taken back in the story of the change too.
  expect((await changes.story("lesson-3")).status).toBe("rolled_back");
  // The one before is the second, so only the digest leads to the first.
  const first = await run([RULE, "--yes", "--to", (digests[0] ?? "").slice(0, 8)]);
  expect([first.exit, live()], first.err).toEqual([0, ONE]);
  const end = await run([RULE, "--yes"]);
  expect([end.exit, end.err]).toEqual([2, expect.stringContaining("no version before 1.0.1")]);
});

it("refuses what is not there", async () => {
  for (const words of [["skill.nobody"], ["../x"], [RULE, "--to", "xyz"], []])
    expect((await run(words)).exit).toBe(2);
});
