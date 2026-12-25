/** Parts of a task and their places: two that share one never work at the same time (plan §8.3, H4). */
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inOrder, MOST_CARDS, type NewCard } from "../src/board/card.ts";
import { asOnDisk, mustBeNoLink, outside, placeIn, sharedPlace } from "../src/board/scope.ts";

const card = (id: string, scope: string[], after: string[] = []): NewCard => ({
  ...{ id, scope, after },
  title: id,
  goal: `Do ${id}`,
  done: [],
});

describe("places", () => {
  it("are shared when one is the other or lies in it, in every spelling", () => {
    for (const [one, other] of [
      ["src/a.ts", "src/a.ts"],
      ["src", "src/a.ts"],
      ["src/a/b", "src/a"],
      [".", "docs"],
      ["src/One", "SRC/one"],
      ["Έργο/οδός", "έργο/ΟΔΌΣ"],
      ["καφές".normalize("NFC"), "καφές".normalize("NFD")],
      ["Straße", "STRASSE"],
      ["src//a", "./src/a/"],
    ] as const) {
      expect(sharedPlace([one], ["x", other]), `${one} and ${other}`).toBe(one);
      expect(sharedPlace([other], ["y", one])).toBe(other);
    }
    for (const [one, other] of [
      ["src/a", "src/ab"],
      ["src/a.ts", "src/a.tsx"],
      ["έργο", "έργα"],
      ["a/b", "b/a"],
    ] as const)
      expect(sharedPlace([one], [other]), `${one} and ${other}`).toBeNull();
    expect(sharedPlace([], ["."])).toBeNull();
  });

  it("tell which files lie in none of them", () => {
    const files = ["src/a/x.ts", "SRC/A/y.ts", "src/ab.ts", "README.md"];
    expect(outside(files, ["src/a"])).toEqual(["src/ab.ts", "README.md"]);
    expect(outside(files, ["."])).toEqual([]);
    expect(outside(files, [])).toEqual(files);
  });

  it("are written as a contract writes them", () => {
    expect(placeIn(" ./src/a/ ")).toBe("src/a");
    expect(placeIn("Έργο/β")).toBe("Έργο/β");
    for (const wrong of ["", " ", "/etc", "../x", "a/../b", "a//b", "./"])
      expect(() => placeIn(wrong), wrong).toThrow(/is no place in the project/);
  });

  it("get the spelling of the disk, where the disk knows them by another one too", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "έργο-")));
    try {
      await mkdir(join(root, "Μέρη"));
      await writeFile(join(root, "Μέρη", "Readme.md"), "");
      // Some disks tell `A` from `a`. There another spelling is another file.
      const isOne = await stat(join(root, "μέρη")).then(
        () => true,
        () => false,
      );
      for (const typed of ["Μέρη/Readme.md", "μέρη/README.MD", "ΜΈΡΗ/readme.md"])
        expect(await asOnDisk(root, typed)).toBe(isOne ? "Μέρη/Readme.md" : typed);
      expect(await asOnDisk(root, "μέρη/New/A.ts")).toBe(isOne ? "Μέρη/New/A.ts" : "μέρη/New/A.ts");
      expect(await asOnDisk(root, "New/μέρη")).toBe("New/μέρη");
      expect(await asOnDisk(root, "Μέρη/Readme.md/x")).toBe("Μέρη/Readme.md/x");
      expect(await asOnDisk(root, ".")).toBe(".");
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it("go through no link", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "έργο-")));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src", "a.ts"), "");
      await symlink(join(root, "src"), join(root, "same"));
      await symlink(join(root, "src", "a.ts"), join(root, "src", "b.ts"));
      await mustBeNoLink(root, "src/a.ts");
      await mustBeNoLink(root, "src/new/deep.ts");
      await mustBeNoLink(root, "src/a.ts/below");
      await expect(mustBeNoLink(root, "same/a.ts")).rejects.toThrow(/goes through the link same/);
      await expect(mustBeNoLink(root, "src/b.ts")).rejects.toThrow(/goes through the link b.ts/);
    } finally {
      await rm(root, { recursive: true });
    }
  });
});

describe("the order of the parts", () => {
  const behind = (cards: readonly NewCard[]) =>
    Object.fromEntries(inOrder(cards).map((one) => [one.id, one.behind]));

  it("lets parts without a common place work at once", () => {
    expect(behind([card("a", ["a"]), card("b", ["b"]), card("c", [])])).toEqual({
      a: [],
      b: [],
      c: [],
    });
  });

  it("puts a part behind every earlier one that shares a place with it", () => {
    expect(behind([card("a", ["src"]), card("b", ["SRC/x"]), card("c", ["src/x", "z"])])).toEqual({
      a: [],
      b: ["a"],
      c: ["a", "b"],
    });
  });

  it("says nothing twice: a part that builds on another one waits for it anyway", () => {
    const cards = [card("a", ["src"]), card("b", ["src"], ["a"]), card("c", ["src"], ["b"])];
    expect(behind(cards)).toEqual({ a: [], b: [], c: [] });
  });

  it("begins with what the others build on, whatever the order in which it was written", () => {
    const cards = [card("a", ["a"], ["c"]), card("b", ["b"]), card("c", ["a"])];
    expect(inOrder(cards).map(({ id }) => id)).toEqual(["b", "c", "a"]);
    // The overlap looks the other way round then, and nobody waits in a circle.
    expect(behind(cards)).toEqual({ b: [], c: [], a: [] });
  });

  it("refuses parts that nobody could begin", () => {
    const wrong: [readonly NewCard[], RegExp][] = [
      [[card("a", ["a"]), card("a", ["b"])], /the same name/],
      [[card("a", ["a"], ["x"])], /a waits for x, and there is no such part/],
      [[card("a", ["a"], ["a"])], /a waits for itself/],
      [[card("a", [], ["b"]), card("b", [], ["c"]), card("c", [], ["a"])], /a, b, c wait for each/],
      [Array.from({ length: MOST_CARDS + 1 }, (_, at) => card(`p${at}`, [])), /at most 64 parts/],
    ];
    for (const [cards, why] of wrong) expect(() => inOrder(cards)).toThrow(why);
  });
});
