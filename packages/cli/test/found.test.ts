/** What is told as the change of a task that goes on in the folder of an earlier one, with the real program, a real kernel and real files. */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { FileChange } from "../src/tui/changes.ts";
import { besideFound } from "../src/work/changed.ts";
import { cutOff } from "./support/cut-off.ts";
import { down, many, twoModels } from "./support/two-models.ts";
import { bash, edits, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
/** The copy in which the first task has worked, with a `b.txt` of one line. */
let copy = "";
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
beforeEach(async () => {
  await shop.scene([writes("b.txt", "δύο\n"), says(text("Το έγραψα."))]);
  const { run_id } = await run(["Γράψε το b.txt", "--mode", "worktree"]);
  copy = await folderOf(run_id);
});

async function run(words: readonly string[]): Promise<{ run_id: string }> {
  const ran = await shop.cli(["run", ...words, "--json"]);
  expect(ran.exit, ran.screen).toBe(0);
  return ran.json() as { run_id: string };
}
const contractOf = async (run_id: string) =>
  (await shop.at.system.call("run.get", { run_id })).contract;
const folderOf = async (run_id: string) => (await contractOf(run_id)).project.root;

/** Null: the run has found nothing, so it is compared with its commit. */
async function told(run_id: string): Promise<string[] | null> {
  const { project, base_revision } = await contractOf(run_id);
  expect(project.root).toBe(copy);
  const own = await besideFound(shop.at.system, run_id, project.root, base_revision ?? null);
  return own?.map(lineOf) ?? null;
}
const lineOf = ({ path, how, lines, why }: FileChange): string =>
  [path, how, ...lines.filter(({ sign }) => /[+-]/u.test(sign)).map((one) => one.sign + one.text)]
    .concat(why ?? [])
    .join(" ");

it("names nothing that was there before the task: a new file, a deleted one, a key and a repository inside", async () => {
  rmSync(join(copy, "a.txt"));
  writeFileSync(join(copy, ".env"), "ονομα=ελιά\n");
  mkdirSync(join(copy, "inner"));
  execFileSync("git", ["init", "--quiet", join(copy, "inner")]);
  await shop.modelSays([writes("c.txt", "τρία\n"), says(text("Έτοιμο."))]);
  const { run_id } = await run(["Γράψε το c.txt", "--continue"]);
  expect(await told(run_id)).toEqual(["c.txt new +τρία"]);
});

it("keeps nothing of a file that may hold keys but its digest, and says that it is another one now", async () => {
  writeFileSync(join(copy, ".env"), "ονομα=ελιά\n");
  await shop.modelSays([says(text("Ναι."))]);
  const { run_id } = await run(["Είναι έτοιμο;", "--continue"]);
  expect(await told(run_id)).toEqual([]);
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0, limit: 40 });
  const files = events.flatMap(
    ({ payload }) => (payload as { files?: { path: string }[] }).files ?? [],
  );
  const found = JSON.stringify(files.find(({ path }) => path === ".env"));
  expect(found).toContain("sha256");
  expect(found).not.toContain("evidence://");
  writeFileSync(join(copy, ".env"), "ονομα=συκιά\n");
  expect(await told(run_id)).toEqual([".env changed it may hold keys, so it is not shown"]);
});

it("without copies of files it still knows which ones are others, and says that nobody has kept what they were", async () => {
  await shop.modelSays([edits("b.txt", "δύο\n", "2\n"), says(text("Έτοιμο."))]);
  writeFileSync(join(copy, "c.txt"), "τρία\n");
  const { run_id } = await run(["Άλλαξε το b.txt", "--continue", "--no-snapshots"]);
  expect(await told(run_id)).toEqual([
    "b.txt changed nobody has kept what it was before this task",
  ]);
});

it("a run that somebody goes on with keeps what it had changed before it was cut off", async () => {
  await shop.modelSays([
    ...[edits("b.txt", "δύο\n", "δύο\nτρία\n"), bash("touch x", "c2")],
    ...[says(text("Χωρίς το x.")), says(text("Χωρίς το x."))],
  ]);
  const run_id = await cutOff(shop, "Πρόσθεσε μία γραμμή", undefined, ["--continue"]);
  await shop.cli(["resume", run_id]);
  expect(await told(run_id)).toEqual(["b.txt changed +τρία"]);
});

it("a model that takes the task over tells what the one before it had changed too, and nothing of the earlier task", async () => {
  await twoModels(
    shop,
    [
      ...[writes("b.txt", "δύο\n"), says(text("Το έγραψα."))],
      ...[edits("b.txt", "δύο\n", "δύο\nτρία\n", "c2"), ...many(down(), 8)],
    ],
    [writes("c.txt", "τρία\n"), says(text("Έτοιμο."))],
  );
  copy = shop.root;
  await run(["Γράψε το b.txt", "--mode", "accept-edits"]);
  const { run_id } = await run(["Πρόσθεσε μία γραμμή", "--continue"]);
  const { parent_run_id } = await shop.at.system.call("run.get", { run_id });
  expect(parent_run_id).toBeDefined();
  expect(await told(run_id)).toEqual(["b.txt changed +τρία", "c.txt new +τρία"]);
});
