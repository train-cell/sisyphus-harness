/** A task from the home folder: nothing is read before the person has said which project is meant (plan H4 step 1, H14 P0). */
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { placesNamedIn } from "../src/work/choose.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let home: string;
const GOAL = "Διόρθωσε το pagination στο notes-api.";

beforeAll(async () => {
  shop = await Workshop.open();
  home = realpathSync(join(shop.at.home, ".."));
  for (const place of ["work/notes-api", "archive/notes-api", "work/ledger", "ημερολόγιο"])
    project(place);
  project("Library/notes-api");
  project(".hidden/notes-api");
  project("work/ledger/vendor/notes-api");
  mkdirSync(join(home, "empty/notes-api"), { recursive: true });
  symlinkSync(join(home, "work"), join(home, "link"));
});
beforeEach(async () => {
  await shop.modelSays([says(text("Έτοιμο."))]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

function project(place: string): void {
  mkdirSync(join(home, place), { recursive: true });
  writeFileSync(join(home, place, "package.json"), "{}\n");
  // A project with its own git ends the search.
  if (place === "work/ledger") mkdirSync(join(home, place, ".git"));
}

const countRuns = async () => (await shop.at.system.call("run.list", { limit: 500 })).runs.length;

describe("a task from the home folder", () => {
  it("lists the projects that fit, and begins nothing without an answer", async () => {
    const before = await countRuns();
    const alone = await shop.cli(["run", GOAL], { cwd: home });
    expect(alone.exit).toBe(3);
    expect(alone.err).toContain("2 projects");
    expect(alone.err).toContain("  archive/notes-api\n  work/notes-api\n");
    const json = await shop.cli(["run", GOAL, "--json"], { cwd: home });
    expect(json.json()).toMatchObject({ error: { code: "ERR_INPUT_REQUIRED", exit_code: 3 } });
    const answered = (line: string): Around => ({
      cwd: home,
      isTerminal: true,
      replies: [["Which one?", line]],
    });
    const left: Around = { cwd: home, isTerminal: true };
    const early: Around = { ...left, input: "1\n" };
    for (const around of [...["", "3", "0", "ναι"].map(answered), left, early]) {
      const no = await shop.cli(["run", GOAL], around);
      expect([no.exit, no.err]).toEqual([3, expect.stringContaining("no project was chosen")]);
    }
    expect(await countRuns()).toBe(before);
  });

  it("works in the one that the person names", async () => {
    const done = await shop.cli(["run", GOAL, "--check", "true"], {
      cwd: home,
      isTerminal: true,
      replies: [["Which one?", "2"]],
    });
    expect(done.exit).toBe(0);
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const { contract } = await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
    expect(contract.project.root).toBe(join(home, "work/notes-api"));
  });

  it("asks also when only one fits, and says when none does", async () => {
    const one = await shop.cli(["run", "Διόρθωσε το ledger"], { cwd: home });
    expect([one.exit, one.err]).toEqual([3, expect.stringContaining("names one project")]);
    const none = await shop.cli(["run", "Κάνε κάτι"], { cwd: home });
    expect([none.exit, none.err]).toEqual([2, expect.stringContaining("the place of all of them")]);
    const above = await shop.cli(["run", GOAL], { cwd: dirname(home) });
    expect(above.exit).not.toBe(0);
  });
});

describe("the names in a text", () => {
  it.each([
    ["Δες το work/notes-api", ["work/notes-api"]],
    ["fix `Notes-API`, please", ["archive/notes-api", "work/notes-api"]],
    ["Κοίτα το «ημερολόγιο».", ["ημερολόγιο"]],
    ["Κοίτα το «ημερολόγιο».".normalize("NFD"), ["ημερολόγιο"]],
    ["notes", []],
    ["", []],
  ])("%j", async (words, places) => {
    const found = await placesNamedIn(words, home);
    expect(found.map((place) => place.normalize("NFC"))).toEqual(places);
  });
});
