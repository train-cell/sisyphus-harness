/** What a program leaves that was killed in the middle of a step of git, and work that git itself would not keep (plan H4, §8.3). */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  card,
  done,
  failed,
  git,
  over,
  type Play,
  put,
  read,
  Site,
  stopped,
} from "./support/site.ts";

let site: Site;
beforeEach(async () => {
  site = await Site.open();
});
afterEach(() => site.close());

const writes =
  (name: string, text: string): Play =>
  ({ folder }) => {
    put(folder, name, text);
    return done();
  };
const plays = { a: writes("a/1", "a") };

/** Somebody has taken the part and made its copy, and no run of it ever began. */
async function taken(id: string) {
  const place = { ...site.stage.placeFor(id, 1), base: site.base };
  await site.board.write({ change: "take", card: id, run_id: "run-never", ...place });
  await site.stage.copy(place);
  return place;
}

describe("a copy that git was still making when it was killed", () => {
  it.each([true, false])(
    "does not stop whoever goes on (its folder is there: %s)",
    async (isThere) => {
      await site.cards(card("a", ["a"]));
      const { folder } = await taken("a");
      // Git holds a copy with this lock until it is complete.
      git(site.project, "worktree", "lock", "--reason", "initializing", folder);
      if (!isThere) rmSync(folder, { recursive: true });
      site.again();
      await site.crew(plays).work();
      expect(site.state("a")).toMatchObject({ state: "accepted", failures: 0, why: null });
      expect(site.accepted("a/1")).toBe("a");
      expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["b/whole", "main"] });
    },
  );
});

describe("a lock that a killed git has left", () => {
  it("in the stage does not stop whoever goes on", async () => {
    await site.cards(card("a", ["a"]));
    writeFileSync(join(site.project, ".git/worktrees/whole/index.lock"), "");
    await site.crew(plays).work();
    expect(site.accepted("a/1")).toBe("a");
  });

  it("in the copy of a worker does not cost its work", async () => {
    await site.cards(card("a", ["a"]));
    const { folder } = await taken("a");
    put(folder, "a/half", "μισό");
    writeFileSync(join(site.project, ".git/worktrees/whole-a-1/index.lock"), "");
    site.leave("run-never");
    site.again();
    await site.crew(plays).work();
    expect(site.state("a")).toMatchObject({ state: "accepted", failures: 0 });
    expect(site.accepted("a/half")).toBe("μισό");
  });
});

it("what a killed check has left in the stage is gone before anything is judged there", async () => {
  await site.cards(card("a", ["a"]));
  put(site.stage.folder, "α.txt", "changed by a check");
  put(site.stage.folder, "report.xml", "of a check");
  await site.crew({}).work();
  expect(site.look("α.txt")).toBe("ένα\nδύο\nτρία\n");
  expect(site.has("report.xml")).toBe(false);
});

describe("a worker that was stopped with the whole task", () => {
  it("has not failed, and the next one gets what it has done", async () => {
    await site.cards(card("b", ["b"]), card("a", ["a"]));
    const waits: Play = async ({ folder }, _at, { signal, answered }) => {
      put(folder, "b/half", "μισή ώρα δουλειά");
      answered();
      await new Promise((next) => signal.addEventListener("abort", next, { once: true }));
      return over("lead_stopped");
    };
    const breaks: Play = () => {
      throw new Error("the kernel is gone");
    };
    await expect(site.crew({ a: breaks, b: waits }).work()).rejects.toThrow("the kernel is gone");
    // The kernel says of its run only that the task was stopped.
    site.leave(site.state("b").owner?.run_id ?? "", stopped());
    site.leave(site.state("a").owner?.run_id ?? "", stopped());
    site.again();
    let found = "";
    const goesOn: Play = ({ folder }) => {
      found = read(folder, "b/half");
      put(folder, "b/rest", "κι άλλη μισή");
      return done();
    };
    await site.crew({ ...plays, b: goesOn }).work();
    expect(found).toBe("μισή ώρα δουλειά");
    expect(site.state("b")).toMatchObject({ state: "accepted", failures: 0 });
    expect([site.accepted("b/half"), site.accepted("b/rest")]).toEqual([
      "μισή ώρα δουλειά",
      "κι άλλη μισή",
    ]);
    expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["b/whole", "main"] });
  });
});

describe("a worker that never began", () => {
  it("leaves the reason of the one before it for the next one", async () => {
    await site.cards(card("a", ["a"]));
    site.isDead = ({ payload }) => payload.change === "take" && site.state("a").failures === 1;
    await expect(site.crew({ a: () => failed("λείπει το τεστ") }).work()).rejects.toThrow("gone");
    site.again();
    const place = { ...site.stage.placeFor("a", 2), base: site.base };
    await site.board.write({ change: "take", card: "a", run_id: "run-never", ...place });
    site.again();
    await site.crew(plays).work();
    expect(site.errands.at(-1)?.goal).toContain("> λείπει το τεστ");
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
    await site
      .crew({
        a: (errand, at, around) => {
          if (scope[0] === "a") put(errand.folder, "a/1", "a");
          return writes(name, "δουλειά")(errand, at, around);
        },
      })
      .work();
    const folder = site.state("a").owner?.folder ?? "";
    expect(read(folder, name)).toBe("δουλειά");
    expect(site.notes.join("\n")).toContain("git ignores");
    expect(site.notes.join("\n")).toContain(folder);
    expect(site.accepted("a/1")).toBe(scope[0] === "a" ? "a" : null);
  });

  it("that a program has built go with the copy, and the person hears of them", async () => {
    await site.cards(card("a", ["a"]));
    await site
      .crew({
        a: (errand, at, around) => {
          put(errand.folder, "a/__pycache__/x.pyc", "machine");
          return writes("a/1", "a")(errand, at, around);
        },
      })
      .work();
    expect(existsSync(site.state("a").owner?.folder ?? "")).toBe(false);
    expect(site.notes).toEqual(["a: git ignores a/__pycache__/, so nothing of it was taken"]);
  });
});

it("work that nobody took is on a branch, and the person hears which one", async () => {
  await site.cards(card("a", ["a"], { done: ["never"] }));
  await site.crew(plays, async () => "δεν πέρασε").work();
  expect(site.notes).toEqual(["what was done of a is on the branch b/whole-a-2"]);
});

it("a worker that has gone to another branch in its copy does not move that branch", async () => {
  git(site.project, "branch", "της-Μαρίας");
  await site.cards(card("a", ["a"]));
  await site
    .crew({
      a: (errand, at, around) => {
        git(errand.folder, "checkout", "--quiet", "της-Μαρίας");
        return writes("a/1", "a")(errand, at, around);
      },
    })
    .work();
  expect(git(site.project, "rev-parse", "της-Μαρίας").trim()).toBe(site.base);
  expect(site.accepted("a/1")).toBe("a");
});
