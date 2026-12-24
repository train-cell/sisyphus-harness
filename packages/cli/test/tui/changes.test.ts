/** What a run has changed in the files, line by line, against what was there before it began (plan §14, H12). */
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Before, compared, type FileChange } from "../../src/tui/changes.ts";

let root = "";
let kept = "";
const git = (...words: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t", ...words]);
const put = (name: string, text: string | Buffer) => writeFileSync(join(root, name), text);
const signs = (change: FileChange | undefined) =>
  change?.lines.map(({ sign, text }) => sign + text);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "δοκιμή-")));
  kept = realpathSync(mkdtempSync(join(tmpdir(), "kept-")));
  git("init", "--quiet", "-b", "main");
  put("a.txt", "ένα\nδύο\nτρία\n");
  put("old.txt", "x\n");
  put("dirty.txt", "from the commit\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
});
afterEach(() => {
  for (const folder of [root, kept]) rmSync(folder, { recursive: true, force: true });
});

describe("the changes of a run", () => {
  it("are new, changed and deleted files, with their lines in Greek too", async () => {
    const before = await Before.look(root, kept);
    put("a.txt", "ένα\nδύο και μισό\nτρία\n");
    put("νέο αρχείο.txt", "α\nβ\n");
    unlinkSync(join(root, "old.txt"));
    const changes = await before.changes([]);
    expect(changes.map(({ path, how, added, removed }) => [path, how, added, removed])).toEqual([
      ["a.txt", "changed", 1, 1],
      ["old.txt", "deleted", 0, 1],
      ["νέο αρχείο.txt", "new", 2, 0],
    ]);
    expect(signs(changes[0])).toEqual([" ένα", "-δύο", "+δύο και μισό", " τρία"]);
    expect(changes[0]?.lines[1]).toMatchObject({ old: 2, now: null });
    expect(changes[0]?.lines[2]).toMatchObject({ old: null, now: 2 });
  });

  it("leave out what the person had changed before", async () => {
    put("dirty.txt", "mine\n");
    put("also mine.txt", "not in git\n");
    put(".env", "TOKEN=mine\n");
    const before = await Before.look(root, kept);
    expect(await before.changes([])).toEqual([]);
    put("dirty.txt", "mine\nand of the run\n");
    const [only, second] = await before.changes([]);
    expect(signs(only)).toEqual([" mine", "+and of the run"]);
    expect(second).toBeUndefined();
  });

  it("are found also when the run has made a commit", async () => {
    const before = await Before.look(root, kept);
    put("a.txt", "ένα\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "second");
    expect((await before.changes([])).map(({ path, removed }) => [path, removed])).toEqual([
      ["a.txt", 2],
    ]);
  });

  it("show no line of a file that is not text, or that may hold keys", async () => {
    put(".env", "TOKEN=old\n");
    const before = await Before.look(root, kept);
    expect(readdirSync(kept)).toEqual([]);
    put(".env", "TOKEN=new\n");
    put("picture.bin", Buffer.from([0, 1, 2, 3]));
    const changes = await before.changes([".env"]);
    expect(changes.map(({ path, lines, why }) => [path, lines.length, why])).toEqual([
      [".env", 0, "it may hold keys, so it is not shown"],
      ["picture.bin", 0, "it is no text"],
    ]);
  });

  it("name a pipe that a command has made, and never open it, because nobody writes into it", async () => {
    const before = await Before.look(root, kept);
    unlinkSync(join(root, "a.txt"));
    for (const name of ["a.txt", "pipe.txt"]) execFileSync("mkfifo", [join(root, name)]);
    symlinkSync("pipe.txt", join(root, "to the pipe"));
    symlinkSync("old.txt", join(root, "to a file"));
    const changes = await before.changes(["pipe.txt"]);
    const why = "it is no plain file";
    expect(changes.map((one) => [one.path, one.why ?? signs(one)])).toEqual([
      ["a.txt", why],
      ["pipe.txt", why],
      // What a link leads to is not shown, only where it leads.
      ["to a file", ["+old.txt"]],
      ["to the pipe", why],
    ]);
  }, 10_000);

  it("are not looked at any more when nobody waits for them", async () => {
    const end = new AbortController();
    const base = git("rev-parse", "HEAD").toString().trim();
    const before = Before.clean(root, base, end.signal);
    put("a.txt", "ένα\n");
    end.abort();
    await expect(before.changes([])).rejects.toThrow(/abort/i);
  });

  it("are only names where there is no git, because nobody knows what was there", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "bare-")));
    try {
      const before = await Before.look(folder, kept);
      writeFileSync(join(folder, "a.txt"), "1\n");
      const changes = await before.changes(["a.txt"]);
      expect(changes).toMatchObject([
        {
          path: "a.txt",
          how: "changed",
          lines: [],
          why: "without git nobody knows what was there before",
        },
      ]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("start no program that the settings of the repository name", async () => {
    git("config", "diff.external", "/usr/bin/false");
    put(".gitattributes", "*.txt diff=evil\n");
    git("config", "diff.evil.textconv", "/usr/bin/false");
    const before = await Before.look(root, kept);
    put("a.txt", "ένα\n");
    const found = (await before.changes([])).find(({ path }) => path === "a.txt");
    expect(found?.removed).toBe(2);
  });
});

describe("a copy of the project", () => {
  it("began with exactly its commit, so everything else is from the run", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();
    put("a.txt", "ένα\n");
    const [only, second] = await Before.clean(root, base).changes([]);
    expect(only).toMatchObject({ path: "a.txt", how: "changed", removed: 2 });
    expect(second).toBeUndefined();
  });
});

describe("two texts", () => {
  it("are compared line by line, before anything is written", async () => {
    const change = await compared(kept, "φάκελος/a.txt", "ένα\nδύο\n", "ένα\nτρία\n");
    expect(change).toMatchObject({ path: "φάκελος/a.txt", how: "changed", added: 1, removed: 1 });
    expect(signs(change)).toEqual([" ένα", "-δύο", "+τρία"]);
    expect(readdirSync(kept)).toEqual([]);
  });

  it("may be a new file, also an empty one", async () => {
    expect(await compared(kept, "b.txt", null, "ένα\n")).toMatchObject({ how: "new", added: 1 });
    expect(await compared(kept, "b.txt", null, "")).toMatchObject({ how: "new", lines: [] });
  });
});
