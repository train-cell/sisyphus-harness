/** A task in parts whose program is killed while a part is joined (SIGKILL of a real process), and `rewind` of the task brings the files
 * back (plan H12, §7.6). The kill comes while the check of the part runs: after the part is in the folder, before it is accepted. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { allow } from "./support/stand-ins.ts";
import { flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { twoModels } from "./support/two-models.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "planned", "parallel", "scripted");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["--mode", "accept-edits"];
const done = (words: string) => says(text(words));

/** The folder that a run works in: the copy of the task, which is not always the folder of the project. */
const rootOf = async (run_id: string): Promise<string> =>
  (await shop.at.system.call("run.get", { run_id })).contract.project.root;

describe("a task in parts whose program is killed while a part is joined", () => {
  it("is rewound: the part that came into the folder goes away again", async () => {
    await shop.scene([
      partOf("part-1", writes("one/x.txt", "1\n")),
      partOf("part-1", done("Ένα.")),
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-2", done("Δύο.")),
    ]);
    // The check of each part may change something, so it asks; it is ignored by git, so it is not part of a commit.
    writeFileSync(shop.inProject(".gitignore"), "built.log\n");
    shop.git("add", ".gitignore");
    shop.git("commit", "--quiet", "-m", "rules");
    /** Says yes to the check, and waits until it is on its way: the part is then in the folder, and not yet accepted. */
    const checking = async (runId: string) => {
      const said = await allow(shop, await shop.questionCode());
      expect(said.exit, flat(said)).toBe(0);
      for (;;) {
        const { effects } = await shop.at.system.call("run.review", { run_id: runId });
        if (effects.some(({ state }) => state === "dispatched")) return;
        await new Promise((next) => setTimeout(next, 20));
      }
    };
    const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
    // The first run of the check sleeps, so the program is killed in the middle of the join of part-1.
    const slow = "test -f built.log || { touch built.log; sleep 30; }; test -f one/x.txt";
    const lead = await cutOff(shop, "Δύο φάκελοι", checking, [...EDITS, ...parts, "--check", slow]);
    // The part came into the folder of the task before the kill, and nothing of part-2 did.
    const folder = await rootOf(lead);
    expect(existsSync(join(folder, "one/x.txt"))).toBe(true);
    expect(existsSync(join(folder, "two/x.txt"))).toBe(false);
    // The record of the task has the begin of the join and no end: the kill came in the middle of it.
    const { events } = await shop.at.system.call("run.events", { run_id: lead, after_seq: 0 });
    const joins = events.map(
      ({ payload }) => payload as { phase?: string; files?: { path: string }[] },
    );
    expect(
      joins
        .filter(({ phase }) => phase === "files_begin")
        .map(({ files }) => files?.map(({ path }) => path)),
    ).toEqual([["one/x.txt"]]);
    expect(joins.filter(({ phase }) => phase === "files_end")).toEqual([]);
    // The task is ended by the person first: a rewind never runs while a run of the project is open.
    const cancelled = await shop.cli(["cancel", lead]);
    expect(cancelled.exit, flat(cancelled)).toBe(0);
    // The first part is a run of its own, in a copy of the task. Its rewind covers that copy only, and says so.
    const part = (await runsIn(shop)).find(({ parent_run_id }) => parent_run_id === lead);
    expect(part).toBeDefined();
    const partRewind = await shop.cli(["rewind", part?.run_id ?? "", "--yes"]);
    expect(partRewind.exit, flat(partRewind)).toBe(0);
    expect(flat(partRewind)).toContain("only its own folder is brought back");
    expect(existsSync(join(folder, "one/x.txt"))).toBe(true);
    // A task in parts has no turns, so a turn of it is refused with the reason, and is not "nothing to bring back".
    const turn = await shop.cli(["rewind", lead, "--turn", "1", "--yes"]);
    expect(turn.exit, flat(turn)).toBe(2);
    expect(flat(turn)).toContain("was done in parts and has no turns");
    // Then the task is rewound: the part that came into its folder goes away again.
    const rewound = await shop.cli(["rewind", lead, "--yes"]);
    expect(rewound.exit, flat(rewound)).toBe(0);
    expect(existsSync(join(folder, "one/x.txt"))).toBe(false);
    expect(existsSync(join(folder, "two/x.txt"))).toBe(false);
  });
});

describe("a task that one agent plans and another one does in the folder of the task", () => {
  it("is rewound with the work of that agent, because it is in the same conversation", async () => {
    await shop.scene([done("Ναι.")]);
    // A file that is there is only written over by whoever has read all of it and says what it is now.
    const digest = createHash("sha256").update("ένα\n").digest("hex").slice(0, 12);
    await twoModels(
      shop,
      [
        calls(
          call("r0", "read"),
          args({ path: "a.txt" }),
          call("c1", "write"),
          args({ path: "a.txt", text: "αλλαγμένο\n", digest }),
        ),
        writes("νέο.txt", "νέο\n", "c2"),
        done("Έγινε."),
      ],
      [done("Άλλαξε το a.txt."), done('{"verdict": "good", "findings": []}')],
    );
    const words = ["run", "Άλλαξε το a.txt", ...EDITS, "--plan-first", "--json"];
    const ran = await shop.cli(words);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).toBe("αλλαγμένο\n");
    const { run_id } = ran.json() as { run_id: string };
    // The run that a person sees has changed no file itself: the changes are in the record of the agent below it.
    const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
    const phases = events.map(({ payload }) => (payload as { phase?: string }).phase);
    expect(phases).not.toContain("files_begin");
    const rewound = await shop.cli(["rewind", run_id, "--yes"]);
    expect(rewound.exit, flat(rewound)).toBe(0);
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).toBe("ένα\n");
    expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
  });
});
