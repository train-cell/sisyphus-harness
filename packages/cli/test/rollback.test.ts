/** `rollback`: an earlier version of what the harness has learned, over the real kernel and its store (plan H12). */
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalSha256 } from "@harness/protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ruleId } from "../src/parts/rules.ts";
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

/** Two rules whose digests begin with the same six signs, which are enough to name a version. */
function alike(): readonly [string, string, string] {
  const seen = new Map<string, string>();
  for (let at = 0; ; at += 1) {
    const word = `κανόνας ${at}`;
    const text = ruleOf(word)["RULE.md"] ?? "";
    const sha256 = createHash("sha256").update(text).digest("hex");
    const file = { path: "RULE.md", sha256, bytes: Buffer.byteLength(text), executable: false };
    const begins = canonicalSha256([file]).slice(0, 6);
    const other = seen.get(begins);
    if (other !== undefined) return [other, word, begins];
    seen.set(begins, word);
  }
}

it("takes no version when the beginning of a digest fits two of them, and the whole digest leads to each", async () => {
  // A part of its own, so that the tests before it change nothing here.
  const OTHER = ruleId("other-model");
  const liveOf = () => readFileSync(changes.liveFile(OTHER, "RULE.md"), "utf8");
  const [one, other, begins] = alike();
  const older = await changes.taught("lesson-alike-1", OTHER, ruleOf(one));
  const newer = await changes.taught("lesson-alike-2", OTHER, ruleOf(other));
  await changes.taught("lesson-alike-3", OTHER, ruleOf("ο τελευταίος"));
  expect([older.slice(0, 6), newer.slice(0, 6)]).toEqual([begins, begins]);
  const before = liveOf();
  const both = await run([OTHER, "--yes", "--to", begins]);
  expect([both.exit, liveOf()]).toEqual([2, before]);
  expect(both.err).toContain("Type more of it");
  const back = await run([OTHER, "--yes", "--to", older]);
  expect([back.exit, liveOf()], back.err).toEqual([0, ruleOf(one)["RULE.md"]]);
});

it("finds a version also when an older one is damaged, and does not take two for one", async () => {
  const PART = ruleId("worn-model");
  const liveOf = () => readFileSync(changes.liveFile(PART, "RULE.md"), "utf8");
  const [one, other, begins] = alike();
  const damaged = await changes.taught("lesson-worn-1", PART, ruleOf(one));
  const whole = await changes.taught("lesson-worn-2", PART, ruleOf(other));
  await changes.taught("lesson-worn-3", PART, ruleOf("ο τελευταίος"));
  const before = liveOf();
  const manifest = join(shop.at.home, "store/artifacts", PART, "manifests", `${damaged}.json`);
  chmodSync(manifest, 0o600);
  writeFileSync(manifest, "{");
  // Its digest is known, although nobody can read what it was.
  const both = await run([PART, "--yes", "--to", begins]);
  expect([both.exit, both.err], both.err).toEqual([2, expect.stringContaining("Type more of it")]);
  const gone = await run([PART, "--yes", "--to", damaged.slice(0, 12)]);
  expect([gone.exit === 0, liveOf()]).toEqual([false, before]);
  const back = await run([PART, "--yes", "--to", whole.slice(0, 12)]);
  expect([back.exit, liveOf()], back.err).toEqual([0, ruleOf(other)["RULE.md"]]);
});

it("refuses what is not there", async () => {
  for (const words of [["skill.nobody"], ["../x"], [RULE, "--to", "xyz"], []])
    expect((await run(words)).exit).toBe(2);
});
