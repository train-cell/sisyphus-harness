/** New words for a conversation (plan §7.6, H4, scenario A2): it stays in its project, goes to another one, or asks. With the real program. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { snapshotTree } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
let place: string;
let work: string;
let archive: string;
let count = 0;
/** More than any test here asks for. */
const ANSWERS = Array.from({ length: 9 }, () => says(text("Έτοιμο.")));

beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());
// The projects of the next test have the same names, and a folder that is gone is no project any more.
afterEach(() => rmSync(place, { recursive: true, force: true }));

/** Two projects of a person, and a conversation in each one. The one in `ledger-work` is the last. */
beforeEach(async () => {
  await shop.scene(ANSWERS);
  count += 1;
  place = join(realpathSync(join(shop.at.home, "..")), `person-${count}`);
  work = projectIn("work", "ledger-work");
  archive = projectIn("archive", "ledger-archive");
  await flag("on");
  for (const cwd of [archive, work])
    expect(await run(["Έτρεξα τα τεστ."], { cwd })).toMatchObject({ exit: 0 });
});

function projectIn(folder: string, name: string): string {
  const root = join(place, folder, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "totals.py"), "total = 1\n");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  return root;
}

async function flag(value: "on" | "off"): Promise<void> {
  const said = await shop.cli(["flags", "set", "context.follow_up_rules", value]);
  expect(said.exit).toBe(0);
}

const run = (words: readonly string[], around: Around = {}) =>
  shop.cli(["run", ...words], { cwd: work, ...around });

/** The runs of the person in these projects, the newest first. */
async function runs() {
  const { runs: all } = await shop.at.system.call("run.list", { limit: 50 });
  const found = await Promise.all(
    all.map(({ run_id }) => shop.at.system.call("run.get", { run_id })),
  );
  return found
    .filter(({ contract }) => contract.project.root.startsWith(place))
    .map(({ contract, session_id }) => ({
      root: contract.project.root,
      mode: contract.mode,
      goal: contract.goal,
      session_id,
    }));
}

const GOES = [
  ["el", "Πάμε στο ledger-archive τώρα."],
  ["en", "Switch to project ledger-archive and check the build."],
] as const;

it.each(GOES)("goes to the project that is named: %s", async (_, words) => {
  const [before] = await runs();
  expect((await run([words, "--continue"])).exit).toBe(0);
  const [now, last] = await runs();
  expect(now).toMatchObject({ root: archive, goal: words });
  // It is a conversation of its own. The one before stays as it was.
  expect(now?.session_id).not.toBe(before?.session_id);
  expect(last).toEqual(before);
  // Whoever goes on there goes on with this one.
  expect((await run(["και τώρα;", "--continue"], { cwd: archive })).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: archive, session_id: now?.session_id });
});

it("goes on with the open project when the rules are off, whatever the words say", async () => {
  await flag("off");
  const [before] = await runs();
  expect((await run([GOES[0][1], "--continue"])).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: work, session_id: before?.session_id });
});

it.each([
  ["another project", () => `Διόρθωσε το totals.py στο ${archive}`, "name another project"],
  ["in English", () => `Fix the totals in ${archive}/totals.py`, "name another project"],
  ["neither", () => "στο άλλο project;", "do not say which project"],
  ["an unknown one", () => "Πάμε στο ledger-old", "had no conversation yet"],
])("asks and begins nothing when the words are not clear: %s", async (_, words, why) => {
  const [before, files] = [await runs(), snapshotTree(place)];
  const said = await run([words(), "--continue"]);
  expect(said.exit).toBe(3);
  expect(said.err).toContain(why);
  // To stay is an answer too, so the open one is the first of them.
  expect(said.err).toMatch(/\n {2}\S+\/work\/ledger-work\n {2}\S+\/archive\/ledger-archive\n/);
  expect(said.err).toContain("Nothing was read or changed");
  expect(await runs()).toEqual(before);
  expect(snapshotTree(place)).toEqual(files);
});

it("asks which one when two other projects have the name that was said", async () => {
  const second = projectIn("second", "ledger-archive");
  expect((await run(["Έτρεξα τα τεστ."], { cwd: second })).exit).toBe(0);
  const [before, files] = [await runs(), snapshotTree(place)];
  const said = await run([GOES[0][1], "--continue"]);
  expect(said.exit).toBe(3);
  expect(said.err).toContain("Several projects have this name:");
  for (const one of ["work/ledger-work", "archive/ledger-archive", "second/ledger-archive"])
    expect(said.err).toContain(`/${one}\n`);
  expect(await runs()).toEqual(before);
  expect(snapshotTree(place)).toEqual(files);
});

it("understands the folder in the form in which it was shown", async () => {
  const said = await run(["στο άλλο project;", "--continue"]);
  const shown = /~\/\S+\/ledger-archive/.exec(said.err)?.[0];
  expect((await run([`Πάμε στο ${shown}`, "--continue"])).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: archive });
});

it("does what the person at the terminal answers", async () => {
  const words = [`Δες το ${archive}`, "--continue"];
  const answer = (typed: string) =>
    run(words, { isTerminal: true, replies: [["Which one?", typed]] });
  const [before] = await runs();
  expect((await answer("1")).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: work, session_id: before?.session_id });
  expect((await answer("2")).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: archive });
  const all = await runs();
  expect((await answer("")).exit).toBe(3);
  expect(await runs()).toEqual(all);
});

it("asks nothing when the project was said beside the words", async () => {
  const words = [`Σύγκρινε με το ${archive}`, "--continue", "--project", work];
  expect((await run(words)).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: work });
});

it("does not offer a project that is gone", async () => {
  rmSync(archive, { recursive: true });
  const said = await run(["στο άλλο project;", "--continue"]);
  expect(said.exit).toBe(3);
  expect(said.err).not.toContain("ledger-archive");
});

it("lets words take the right to write, and never give it", async () => {
  const change = [writes("totals.py", "total = 2\n"), says(text("Έτοιμο."))];
  await shop.modelSays(change);
  const free = ["--mode", "accept-edits"];
  const reads = await run(["μόνο δες, μην αλλάξεις τίποτα", "--continue", ...free]);
  expect((await runs())[0]).toMatchObject({ root: work, mode: "plan" });
  expect(reads.exit).not.toBe(3);
  expect(readFileSync(join(work, "totals.py"), "utf8")).toBe("total = 1\n");
  // Now the conversation only reads. Words alone do not open it again.
  const all = await runs();
  const asked = await run(["διόρθωσε το totals.py", "--continue"]);
  expect(asked.exit).toBe(3);
  expect(asked.err).toContain("--mode accept-edits");
  expect(await runs()).toEqual(all);
  // A question is no change, and goes on.
  await shop.modelSays(ANSWERS);
  expect((await run(["πόσα τεστ έμειναν;", "--continue"])).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ mode: "plan" });
  // The person gives the right beside the words.
  await run(["διόρθωσε το totals.py", "--continue", ...free]);
  expect((await runs())[0]).toMatchObject({ mode: "accept_edits" });
});

it("takes the limit of the words along into the other project", async () => {
  const words = "πάμε στο ledger-archive, χωρίς αλλαγές";
  expect((await run([words, "--continue", "--mode", "accept-edits"])).exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: archive, mode: "plan" });
});

it("reads words from a pipe once", async () => {
  const said = await run(["-", "--continue"], { input: `${GOES[0][1]}\n` });
  expect(said.exit).toBe(0);
  expect((await runs())[0]).toMatchObject({ root: archive, goal: GOES[0][1] });
});
