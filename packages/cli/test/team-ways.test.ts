/** How a person asks for several agents, and what is refused before anything begins (plan §8.3). */
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { askedWay, listedParts, WAY_OPTIONS } from "../src/team/ways.ts";
import { flat, runsIn, switchOff, switchOn } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let model: ReplayServer;
beforeAll(async () => {
  shop = await Workshop.open();
  model = await shop.scene([says(text("Nobody should have asked me."))]);
  writeFileSync(shop.inProject("lead.js"), "return 1");
  writeFileSync(shop.inProject("empty.js"), "  \n");
  mkdirSync(shop.inProject("src"));
  symlinkSync("src", shop.inProject("link"));
  await switchOn(shop, "parallel", "scripted");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const PARTS = ["--part", "a.txt: the first", "--part", "b.txt: the second"];

describe("a way of working that cannot be used", () => {
  it.each<[string, readonly string[], string]>([
    ["two ways at once", ["--plan-first", "--split"], "a task is worked on in one way"],
    ["parts and a split", [...PARTS, "--split"], "a task is worked on in one way"],
    ["a script and one agent", ["--script", "lead.js", "--single"], "worked on in one way"],
    ["a way whose flag is off", ["--plan-first"], "orchestration.planned is switched off"],
    ["parts of a plan", [...PARTS, "--mode", "plan"], "a plan changes nothing"],
    ["a part without a place", ["--part", "write everything"], '--part takes "PATH: WHAT"'],
    ["a part without words", ["--part", "a.txt:"], '--part takes "PATH: WHAT"'],
    ["one part", ["--part", "a.txt: all of it"], "one part is the whole task"],
    ["a part outside of the project", ["--part", "../x: this", ...PARTS], '"../x" is no place'],
    ["a part behind a link", ["--part", "link/x: this", ...PARTS], "goes through the link link"],
    [
      "a part outside of the places of the task",
      ["--scope", "src", ...PARTS],
      "part-1 wants a.txt, which this task may not change",
    ],
    ["a script that is not there", ["--script", "none.js"], "the script cannot be read"],
    ["an empty script", ["--script", "empty.js"], "empty.js is empty"],
    ["a planner without a plan", ["--planner", "replay/replay-model"], "nobody plans or reviews"],
    [
      "a planner that nobody knows",
      ["--split", "--planner", "replay/other"],
      'there is no model "replay/other"',
    ],
  ])("%s is refused with its reason, and nothing is asked or begun", async (_what, words, why) => {
    const done = await shop.cli(["run", "Κάνε το", ...words]);
    expect(flat(done)).toContain(why);
    expect(done.exit).toBe(2);
    expect(model.player.requests).toHaveLength(0);
    expect(await runsIn(shop)).toEqual([]);
    expect(shop.git("branch", "--list").trim()).toBe("* main");
  });

  it("names the command that switches it on", async () => {
    await switchOff(shop, "parallel");
    const done = await shop.cli(["run", "Κάνε το", ...PARTS]);
    expect(flat(done)).toContain("flags set orchestration.parallel on");
    await switchOn(shop, "parallel");
  });
});

describe("the options", () => {
  const given = (options: Record<string, string | boolean | readonly string[]>) => ({
    ...{ places: [], form: "human", plain: false, noBanner: false, help: false, options },
  });

  it("name one way, or none", () => {
    expect(askedWay(given({}) as never)).toBeNull();
    expect(askedWay(given({ part: [] }) as never)).toBeNull();
    expect(askedWay(given({ single: true }) as never)).toBe("single");
    expect(askedWay(given({ "plan-first": true }) as never)).toBe("planned");
    expect(askedWay(given({ part: ["a: b"] }) as never)).toBe("parallel");
    expect(askedWay(given({ split: true }) as never)).toBe("parallel");
    expect(askedWay(given({ script: "x.js" }) as never)).toBe("scripted");
  });

  it("stand in the help of the command, each with its flag", async () => {
    const { out } = await shop.cli(["run", "--help"]);
    for (const name of Object.keys(WAY_OPTIONS)) expect(out).toContain(`--${name}`);
    for (const flag of ["planned", "parallel", "scripted", "critic"])
      expect(out).toContain(`orchestration.${flag}`);
  });
});

describe("a task that lists its parts", () => {
  const listed = async (goal: string, editable_scope = ["."]) => {
    const root = shop.root;
    const project = { project_id: "p", root, display_name: "p" };
    return (await listedParts(goal, { project, editable_scope })).map(
      ({ id, goal: what, scope }) => [id, what, ...scope],
    );
  };

  it("has a clear split when each item names places of its own", async () => {
    const goal =
      "Κάνε αυτά:\n- src/α.ts, README.md: γράψε το α: πρώτα το απλό\n* `docs`: explain it\n";
    mkdirSync(shop.inProject("docs"), { recursive: true });
    expect(await listed(goal)).toEqual([
      ["part-1", "γράψε το α: πρώτα το απλό", "src/α.ts", "README.md"],
      ["part-2", "explain it", "docs"],
    ]);
    expect(await listed("1. src/a.ts: one\n2) lib/b.ts: two")).toHaveLength(2);
  });

  it.each<[string, string]>([
    ["has no list", "Φτιάξε το src/a.ts και το src/b.ts"],
    ["has one item", "- src/a.ts: one"],
    ["has more items than agents work at once", "abcde".replaceAll(/./g, "- src/$&.ts: x\n")],
    ["has an item without a place", "- src/a.ts: one\n- and then test it"],
    ["has an item that begins with a word", "- src/a.ts: one\n- Fix: the bug"],
    ["has an item without words", "- src/a.ts: one\n- src/b.ts: "],
    ["has two items with the same place", "- src/a.ts: one\n- src/A.ts: two"],
    ["has an item inside of another one", "- src: one\n- src/b.ts: two"],
    ["has a place outside of the project", "- src/a.ts: one\n- ../b.ts: two"],
    ["has a place behind a link", "- src/a.ts: one\n- link/b.ts: two"],
    ["has words with spaces for a place", "- src/a.ts: one\n- the file b.ts: two"],
  ])("is one task when it %s", async (_what, goal) => {
    expect(await listed(goal)).toEqual([]);
  });

  it("stays in the places of the task", async () => {
    expect(await listed("- src/a.ts: one\n- lib/b.ts: two", ["src"])).toEqual([]);
  });
});
