/** What a program leaves that was killed in the middle of a step of git, and work that git itself would not keep (plan H4, §8.3). */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bash } from "../../cli/test/support/workshop.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { answers, card, git, held, put, read, Site, STAGE, wrote } from "./support/site.ts";

let site: Site;
beforeEach(async () => {
  site = await Site.open();
});
afterEach(async () => {
  await closeReplays();
  await site.close();
});

const plays = { a: [wrote({ "a/1": "a" }), wrote({ "a/1": "a" })] };
/** The agent has written this file and waits for its model, which says nothing more. */
const begins = (files: Readonly<Record<string, string>>) => [
  ...wrote(files).slice(0, 1),
  held(answers()),
];
const forever = () => new Promise<void>(() => undefined);
const clean = { folders: ["έργο", "whole"], branches: ["main", STAGE] };

describe("a copy that git was still making when it was killed", () => {
  it.each([true, false])(
    "does not stop whoever goes on (its folder is there: %s)",
    async (isThere) => {
      await site.cards(card("a", ["a"]));
      const place = { ...site.stage.placeFor("a", 1), base: site.base };
      // The part is taken, and its program is gone before there was a copy or a run.
      await site.killed({ change: "take", card: "a", isWritten: true });
      await site.again();
      // Git holds a copy with this lock until it is complete. Its own end by a signal is too short a moment to be met by a test.
      await site.stage.copy(place);
      git(site.project, "worktree", "lock", "--reason", "initializing", place.folder);
      if (!isThere) rmSync(place.folder, { recursive: true });
      await (await site.crew(plays)).work();
      expect(site.state("a")).toMatchObject({ state: "accepted", failures: 0, why: null });
      expect(site.accepted("a/1")).toBe("a");
      expect(site.left()).toEqual(clean);
    },
  );
});

describe("a lock that a killed git has left", () => {
  it("in the stage does not stop whoever goes on", async () => {
    await site.cards(card("a", ["a"]));
    writeFileSync(join(site.project, ".git/worktrees/whole/index.lock"), "");
    await (await site.crew(plays)).work();
    expect(site.accepted("a/1")).toBe("a");
  });

  it("in the copy of a worker does not cost its work", async () => {
    await site.cards(card("a", ["a"]));
    const { folder } = site.stage.placeFor("a", 1);
    site.hold = forever;
    await site.says({ a: [begins({ "a/half": "μισό" })] });
    await site.killed(null, () => existsSync(join(folder, "a/half")) && site.requests.length === 2);
    writeFileSync(join(site.project, ".git/worktrees/whole-a-1/index.lock"), "");
    await site.again();
    await (await site.crew(plays)).work();
    expect(site.state("a")).toMatchObject({ state: "accepted", failures: 0 });
    expect([site.accepted("a/half"), site.accepted("a/1")]).toEqual(["μισό", "a"]);
  });
});

it("what a killed check has left in the stage is gone before anything is judged there", async () => {
  await site.cards(card("a", ["a"]));
  put(site.stage.folder, "α.txt", "changed by a check");
  put(site.stage.folder, "report.xml", "of a check");
  await (await site.crew({ a: [[answers()]] })).work();
  expect(site.look("α.txt")).toBe("ένα\nδύο\nτρία\n");
  expect(site.has("report.xml")).toBe(false);
});

describe("a worker that was stopped with the whole task", () => {
  it("has not failed, and the next one gets what it has done", async () => {
    await site.cards(card("b", ["b"]));
    const { folder } = site.stage.placeFor("b", 1);
    site.hold = forever;
    const crew = await site.crew({ b: [begins({ "b/half": "μισή ώρα δουλειά" })] });
    const broken = expect(crew.work()).rejects.toThrow("the program is broken");
    while (!existsSync(join(folder, "b/half")) || site.requests.length < 2)
      await new Promise((next) => setTimeout(next, 20));
    site.stop.abort(new Error("the program is broken"));
    await broken;
    // The kernel says of its run only that the task was stopped.
    const [stopped] = await site.runs();
    expect(stopped).toMatchObject({ state: "cancelled", state_reason: "lead_stopped" });
    await site.again();
    const rest = [bash("cat b/half"), ...wrote({ "b/rest": "κι άλλη μισή" })];
    await (await site.crew({ b: [[], rest] })).work();
    const heard = site.requests.flatMap(({ request }) => request.messages);
    expect(heard.some(({ role, text }) => role === "tool" && text.includes("μισή ώρα"))).toBe(true);
    expect(site.state("b")).toMatchObject({ state: "accepted", failures: 0 });
    expect([site.accepted("b/half"), site.accepted("b/rest")]).toEqual([
      "μισή ώρα δουλειά",
      "κι άλλη μισή",
    ]);
    expect(site.left()).toEqual(clean);
  });
});

describe("a worker that never began", () => {
  it("leaves the reason of the one before it for the next one", async () => {
    await site.cards(card("a", ["a"], { done: ["test -f a/τεστ"] }));
    await site.says({ a: [[answers()]] });
    // The second worker was taken, and its program is gone before the kernel had the run.
    await site.killed({ change: "take", card: "a", isWritten: true, after: 1 });
    await site.again();
    expect(site.state("a")).toMatchObject({ state: "working", failures: 1, takes: 2 });
    await (await site.crew({ a: [[], [], wrote({ "a/τεστ": "a" })] })).work();
    const goals = await site.goals();
    expect(goals).toHaveLength(2);
    expect(goals[1]).toContain("> a check has failed");
    expect(site.state("a")).toMatchObject({ state: "accepted", failures: 1 });
  });
});

describe("files that git ignores", () => {
  beforeEach(() => {
    put(site.project, ".gitignore", "out/\n*.local\n__pycache__/\n");
    git(site.project, "add", ".");
    git(site.project, "commit", "--quiet", "-m", "rules");
    git(site.stage.folder, "reset", "--quiet", "--hard", "main");
  });

  it.each([
    ["a place that git ignores", ["out"], "out/αποτέλεσμα.txt"],
    ["one file among others", ["a"], "a/κλειδιά.local"],
  ])("are not thrown away with the copy: %s", async (_what, scope, name) => {
    await site.cards(card("a", scope));
    const more: Readonly<Record<string, string>> = scope[0] === "a" ? { "a/1": "a" } : {};
    await (await site.crew({ a: [wrote({ ...more, [name]: "δουλειά" })] })).work();
    const folder = site.state("a").owner?.folder ?? "";
    expect(read(folder, name)).toBe("δουλειά");
    expect(site.notes.join("\n")).toContain("git ignores");
    expect(site.notes.join("\n")).toContain(folder);
    expect(site.accepted("a/1")).toBe(scope[0] === "a" ? "a" : null);
  });

  it("and that an earlier try has left stop nobody who does the part after it", async () => {
    await site.cards(card("a", ["a"], { done: ["test -f a/2"] }));
    const first = wrote({ "a/1": "a", "a/κλειδιά.local": "δουλειά" });
    await (await site.crew({ a: [first, wrote({ "a/2": "a" })] })).work();
    expect(site.state("a")).toMatchObject({ state: "accepted", failures: 1 });
    expect([site.accepted("a/1"), site.accepted("a/2")]).toEqual(["a", "a"]);
    // The file is in no commit, so the copy of the first try stays, and its branch with it. The one of the second try is gone.
    const { folder, branch } = site.placeFor("a", 1);
    expect(read(folder, "a/κλειδιά.local")).toBe("δουλειά");
    expect(site.left()).toEqual({
      ...{ folders: ["έργο", "whole", "whole-a-1"], branches: ["main", STAGE, branch] },
    });
  });

  it("that a program has built go with the copy, and the person hears of them", async () => {
    await site.cards(card("a", ["a"]));
    await (
      await site.crew({ a: [wrote({ "a/__pycache__/x.pyc": "machine", "a/1": "a" })] })
    ).work();
    expect(site.accepted("a/1")).toBe("a");
    expect(existsSync(site.state("a").owner?.folder ?? "")).toBe(false);
    expect(site.notes).toEqual(["a: git ignores a/__pycache__/, so nothing of it was taken"]);
  });
});

it("work that nobody took is on a branch, and the person hears which one", async () => {
  await site.cards(card("a", ["a"], { done: ["test -f never"] }));
  await (await site.crew(plays)).work();
  expect(site.notes).toEqual([
    `what was done of a is on the branch ${STAGE}-a-2, and an earlier try on ${STAGE}-a-1`,
  ]);
  expect(git(site.project, "show", `${STAGE}-a-2:a/1`)).toBe("a");
  expect(git(site.project, "show", `${STAGE}-a-1:a/1`)).toBe("a");
});

describe("a try that has changed nothing", () => {
  const never = card("a", ["a"], { done: ["test -f never"] });

  it("leaves no branch behind when its part is given up", async () => {
    await site.cards(never);
    await (await site.crew({ a: [[answers()], [answers()]] })).work();
    expect(site.state("a").state).toBe("given_up");
    expect(site.left()).toEqual(clean);
    expect(site.notes).toEqual([]);
  });

  it("does not hide the work of the one before it, which the person reads", async () => {
    await site.cards(never);
    // The work of the first one lies in the copy of the second one, and somebody takes it away there, for example the person in an editor.
    site.hold = async () => rmSync(join(site.stage.placeFor("a", 2).folder, "a/1"));
    await (await site.crew({ a: [wrote({ "a/1": "a" }), [held(answers())]] })).work();
    expect(site.state("a").state).toBe("given_up");
    expect(site.left().branches).toEqual(["main", STAGE, `${STAGE}-a-1`]);
    expect(site.notes).toEqual([`what was done of a is on the branch ${STAGE}-a-1`]);
    expect(git(site.project, "show", `${STAGE}-a-1:a/1`)).toBe("a");
  });
});

it("a worker that has gone to another branch in its copy does not move that branch", async () => {
  git(site.project, "branch", "της-Μαρίας");
  await site.cards(card("a", ["a"]));
  // The agent may not do that by itself. The person can do it, in a terminal in the same folder.
  site.hold = async () => {
    git(site.stage.placeFor("a", 1).folder, "checkout", "--quiet", "της-Μαρίας");
  };
  await (await site.crew({ a: [begins({ "a/1": "a" })] })).work();
  expect(git(site.project, "rev-parse", "της-Μαρίας").trim()).toBe(site.base);
  expect(site.accepted("a/1")).toBe("a");
});
