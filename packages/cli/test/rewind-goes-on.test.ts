/** The next task of a conversation after a rewind, and after a fork with files (plan §7.6: "Follow-ups keep scope"). A rewind is a run of
 * its own, and it has no limits, no scope and no check that a task could go on with. The real program and kernel; the replay server stands
 * in for the model. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { findConversation } from "../src/tui/conversation.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const project = () => shop.scene([says(text("Ναι."))]);

async function run(words: readonly string[], ...turns: unknown[]): Promise<string> {
  await shop.modelSays([...turns, says(text("Έγινε."))]);
  const said = await shop.cli(["run", ...words, "--json"], atTerminal());
  expect(said.exit, said.err).toBe(0);
  return (said.json() as { run_id: string }).run_id;
}
const contractOf = async (run_id: string) =>
  (await shop.at.system.call("run.get", { run_id })).contract;
async function rewound(target: string) {
  const said = await shop.cli(["rewind", target, "--yes", "--json"]);
  expect(said.exit, said.err).toBe(0);
  return said.json() as { rewind: string; restored: string[]; kept: unknown[] };
}

const LIMITED = ["-m", "accept-edits", "--scope", "src", "--budget", "small", "--check", "true"];

describe("the next task of a conversation after a rewind", () => {
  it("has the mode, the places, the limits and the checks of the task before, and not the ones of the rewind", async () => {
    await project();
    mkdirSync(shop.inProject("src"));
    writeFileSync(shop.inProject("src/x.txt"), "x");
    const first = await run(["Άλλαξέ το", ...LIMITED], bash("printf m > src/x.txt"));
    await rewound(first);
    const [was, is] = [
      await contractOf(first),
      await contractOf(await run(["Και πάλι", "--continue"], bash("printf n > src/x.txt"))),
    ];
    expect(is.editable_scope).toEqual(["src"]);
    expect(is.mode).toBe("accept_edits");
    expect(is.caps).toEqual(was.caps);
    expect(is.acceptance_checks).toEqual(was.acceptance_checks);
    expect(is.privacy).toEqual(was.privacy);
  });

  it("keeps the places also when a plan came before the rewind", async () => {
    await project();
    mkdirSync(shop.inProject("src"));
    const first = await run(["Άλλαξέ το", ...LIMITED], bash("printf m > src/x.txt"));
    await run(["Μόνο ένα σχέδιο", "--continue", "-m", "plan"]);
    await rewound(first);
    const last = await run(["Και τώρα", "--continue", "-m", "accept-edits"]);
    expect((await contractOf(last)).editable_scope).toEqual(["src"]);
  });

  it("`last` is the last work for whoever reads, and for a rewind the last rewind too", async () => {
    await project();
    const first = await run(["Άλλαξέ το", "-m", "accept-edits"], bash("printf m > a.txt"));
    const { rewind } = await rewound("last");
    const seen = (await shop.cli(["inspect", "last", "--json"])).json() as { run?: unknown };
    expect(JSON.stringify(seen)).toContain(first);
    expect(JSON.stringify(seen)).not.toContain(rewind);
    await rewound("last");
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).toBe("m");
  });
});

describe("the terminal app that opens a conversation", () => {
  it("after a rewind it goes on from the task, and not from the rewind", async () => {
    await project();
    const first = await run(["Άλλαξέ το", "-m", "accept-edits"], bash("printf m > a.txt"));
    await rewound(first);
    const { session_id } = await contractOf(first);
    const found = await findConversation(shop.at.system, session_id);
    expect(found.runs.map(({ run_id }) => run_id)).toEqual([first]);
  });

  it("after a fork with files it goes on in the copy, with the limits of the task", async () => {
    await project();
    const first = await run(["Κάνε τα", "-m", "accept-edits", "--budget", "small"], bash("ls"));
    const said = await shop.cli(["fork", first, "--files", "--json"]);
    const { session_id, copy } = said.json() as { session_id: string; copy: { folder: string } };
    const { runs, before } = await findConversation(shop.at.system, session_id);
    expect(runs).toEqual([]);
    expect(before).toMatchObject({ hasCopy: true, contract: { mode: "accept_edits" } });
    expect(before?.contract.project.root).toBe(copy.folder);
    expect(before?.contract.caps).toEqual((await contractOf(first)).caps);
  });
});

describe("a conversation in more than one folder", () => {
  it("a rewind in the project knows only what was done in the project", async () => {
    await project();
    const first = await run(["Ένα", "-m", "accept-edits"], bash("printf one > a.txt"));
    shop.git("commit", "--quiet", "-am", "one");
    const second = await run(
      ["Και σε αντίγραφο", "--continue", "-m", "worktree"],
      bash("printf two > a.txt; printf two > b.txt"),
    );
    // The person has taken the work of the copy into the project. That is theirs now.
    writeFileSync(shop.inProject("b.txt"), "two");
    const told = await rewound(first);
    expect(told.kept).toEqual([]);
    expect(told.restored).toEqual(["a.txt"]);
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).toBe("ένα\n");
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("two");
    const { root } = (await contractOf(second)).project;
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("two");
  });
});

describe("the next task after a fork with files", () => {
  it.each([
    ["as it was", []],
    ["with --mode worktree", ["-m", "worktree"]],
  ])(
    "works on in the copy that has the files, %s, with the limits of the task",
    async (_, mode) => {
      await project();
      const first = await run(
        ["Κάνε τα", "-m", "accept-edits", "--budget", "small", "--check", "true"],
        ...[writes("ένα.txt", "1\n", "c1"), writes("δύο.txt", "2\n", "c2")],
      );
      const said = await shop.cli(["fork", first, "--turn", "1", "--files", "--json"]);
      expect(said.exit, said.err).toBe(0);
      const { session_id, copy } = said.json() as { session_id: string; copy: { folder: string } };
      const next = await run(["Πιο πέρα", "--session", session_id, ...mode], bash("ls > list.txt"));
      const [was, is] = [await contractOf(first), await contractOf(next)];
      expect(is.project.root).toBe(copy.folder);
      const list = readFileSync(join(copy.folder, "list.txt"), "utf8").split("\n");
      expect(list).toContain("ένα.txt");
      expect(list).not.toContain("δύο.txt");
      expect(is.caps).toEqual(was.caps);
      // Another mode has checks of its own.
      if (mode.length === 0) expect(is.acceptance_checks).toEqual(was.acceptance_checks);
      expect(is.mode).toBe(mode.length === 0 ? "accept_edits" : "worktree");
      expect(existsSync(shop.inProject("list.txt"))).toBe(false);
    },
  );
});
