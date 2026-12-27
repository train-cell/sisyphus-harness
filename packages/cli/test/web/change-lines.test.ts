/**
 * The lines of a change through the page's API, with the real kernel, store and `web` command (plan §10.8, M7.4 step 0b). The changes come
 * from the test (`Changes`): lessons that a person has taught, which are in use at once. The answer is the terminal's own lines.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const RULE_FILE = "RULE.md";

let shop: Workshop;
let changes: Changes;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface Line {
  readonly sign: string;
  readonly old: number | null;
  readonly now: number | null;
  readonly text: string;
}
interface File {
  readonly path: string;
  readonly how: string;
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly Line[];
  readonly why: string | null;
  readonly missing: number;
}
interface Lines {
  readonly candidate_id: string;
  readonly files: readonly File[];
}

async function linesOf(id: string) {
  const response = await ask(`/api/v1/evolve/candidates/${id}/change`);
  const json = (await response.json()) as { data?: Lines; error?: { code: string } };
  return { status: response.status, data: json.data, code: json.error?.code };
}

const fileNamed = (data: Lines | undefined, path: string): File => {
  const found = data?.files.find((file) => file.path === path);
  if (found === undefined) throw new Error(`no file ${path} in the change`);
  return found;
};

it("a lesson that makes a new part: its files are new, and their lines carry the words of the person in Greek", async () => {
  await changes.taught("lesson-line-a", RULE, {
    ...ruleOf("Γράφε σύντομα"),
    "NOTES.md": "σημειώσεις\n",
  });
  const seen = await linesOf("lesson-line-a");
  expect(seen.status).toBe(200);
  expect(seen.data?.candidate_id).toBe("lesson-line-a");
  expect(fileNamed(seen.data, RULE_FILE).how).toBe("new");
  expect(fileNamed(seen.data, "NOTES.md").how).toBe("new");
  const rule = fileNamed(seen.data, RULE_FILE);
  expect(rule.lines.every(({ sign }) => sign === "+")).toBe(true);
  expect(rule.lines.map(({ text }) => text).join("\n")).toContain("Γράφε σύντομα");
  expect(fileNamed(seen.data, "NOTES.md").lines.map(({ text }) => text)).toEqual(["σημειώσεις"]);
  expect(rule.missing).toBe(0);
});

it("a second lesson changes its file with the lines that go and come, and a file that it leaves out is deleted", async () => {
  await changes.taught("lesson-line-b", RULE, ruleOf("Γράφε πιο σύντομα"));
  const seen = await linesOf("lesson-line-b");
  expect(seen.status).toBe(200);
  const rule = fileNamed(seen.data, RULE_FILE);
  expect(rule.how).toBe("changed");
  expect(rule.lines.some(({ sign, text }) => sign === "-" && text.includes("Γράφε σύντομα"))).toBe(
    true,
  );
  expect(
    rule.lines.some(({ sign, text }) => sign === "+" && text.includes("Γράφε πιο σύντομα")),
  ).toBe(true);
  const notes = fileNamed(seen.data, "NOTES.md");
  expect(notes.how).toBe("deleted");
  expect(notes.added).toBe(0);
  expect(notes.lines.every(({ sign }) => sign === "-")).toBe(true);
});

it("a file with more lines than are shown: the first 2000 come, and the answer says how many are left out", async () => {
  const big = Array.from({ length: 2100 }, (_, n) => `- τύπος ${n}\n`).join("");
  await changes.taught("lesson-line-c", RULE, { ...ruleOf("Γράφε μικρά"), "BIG.md": big });
  const seen = await linesOf("lesson-line-c");
  expect(seen.status).toBe(200);
  const file = fileNamed(seen.data, "BIG.md");
  expect(file.how).toBe("new");
  expect(file.added).toBe(2100);
  expect(file.lines).toHaveLength(2000);
  expect(file.missing).toBe(100);
  expect(file.why).toContain("2000");
});

it("a change that the kernel does not have is not found, and nothing is made up", async () => {
  const missing = await linesOf("lesson-line-missing");
  expect([missing.status, missing.code]).toEqual([404, "ERR_NOT_FOUND"]);
  expect(missing.data).toBeUndefined();
});

it("a file of the store that is not what its manifest says is refused, and the answer says so", async () => {
  // The version of the third lesson, as the store keeps it, is changed by hand: its digest is no longer the one of the manifest.
  const { items } = await shop.at.owner.call("promotion.candidates", { limit: 100 });
  const found = items.find(({ candidate }) => candidate.candidate_id === "lesson-line-c");
  expect(found).toBeDefined();
  const sha256 = found?.candidate.candidate_sha256 ?? "";
  // The store keeps its files read-only: the file is taken away, and another one with the same name is put in its place.
  const stored = join(shop.at.home, "store", "artifacts", RULE, "versions", sha256, RULE_FILE);
  rmSync(stored, { force: true });
  writeFileSync(stored, "μεταβλήθηκε με το χέρι\n");
  const refused = await linesOf("lesson-line-c");
  expect([refused.status, refused.code]).toEqual([409, "ERR_LEARN_DRIFT"]);
  expect(refused.data).toBeUndefined();
});
