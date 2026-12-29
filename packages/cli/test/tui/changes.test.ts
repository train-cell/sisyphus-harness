/** What a run has changed in the files, line by line, against what was there before it began (plan §14, H12). */
import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Before, compared, type FileChange } from "../../src/tui/changes.ts";
import { inFolder } from "../../src/work/held-file.ts";

let root = "";
let kept = "";
/** A folder that is not of the project. */
let out = "";
const git = (...words: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t", ...words]);
const put = (name: string, text: string | Buffer) => writeFileSync(join(root, name), text);
const signs = (change: FileChange | undefined) =>
  change?.lines.map(({ sign, text }) => sign + text);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "δοκιμή-")));
  kept = realpathSync(mkdtempSync(join(tmpdir(), "kept-")));
  out = realpathSync(mkdtempSync(join(tmpdir(), "out-")));
  git("init", "--quiet", "-b", "main");
  put("a.txt", "ένα\nδύο\nτρία\n");
  put("old.txt", "x\n");
  put("dirty.txt", "from the commit\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const folder of [root, kept, out]) rmSync(folder, { recursive: true, force: true });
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
  });

  it("show nothing from outside through a folder that a command has exchanged for a link", async () => {
    mkdirSync(join(root, "dir"));
    put("dir/a.txt", "of the project\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "second");
    put("dir/mine.txt", "mine\n");
    const before = await Before.look(root, kept);
    put("dir/new.txt", "of the run\n");
    renameSync(join(root, "dir"), join(root, "away"));
    // The same names, so every look at a path finds a plain file.
    for (const name of ["a.txt", "mine.txt", "new.txt"])
      writeFileSync(join(out, name), "outside\n");
    symlinkSync(out, join(root, "dir"));
    const changes = await before.changes(["dir/new.txt", "../out.txt"]);
    expect(JSON.stringify(changes)).not.toContain('"outside"');
    const shown = changes.map((one) => [one.path, one.how, one.why ?? signs(one)]);
    const why = "its folder leads to another place now, so it is not shown";
    expect(shown).toEqual([
      ["../out.txt", "changed", why],
      ["away/a.txt", "new", ["+of the project"]],
      ["away/mine.txt", "new", ["+mine"]],
      ["away/new.txt", "new", ["+of the run"]],
      // Where a link leads is shown, and no more of it.
      ["dir", "new", [`+${out}`]],
      ["dir/a.txt", "deleted", ["-of the project"]],
      ["dir/mine.txt", "deleted", ["-mine"]],
      ["dir/new.txt", "changed", why],
    ]);
  });

  it("show nothing from outside either while a command exchanges the folder again and again", async () => {
    mkdirSync(join(root, "dir"));
    const names = Array.from({ length: 12 }, (_, at) => `n${at}.txt`);
    for (const name of names) {
      put(`dir/${name}`, "of the project\n");
      writeFileSync(join(out, name), "outside\n");
    }
    const before = Before.clean(root, git("rev-parse", "HEAD").toString().trim());
    const stop = join(kept, "stop");
    const turns = 'until [ -e "$2" ]; do mv dir away; ln -s "$1" dir; rm dir; mv away dir; done';
    const child = spawn("/bin/sh", ["-c", turns, "sh", out, stop], { cwd: root, stdio: "ignore" });
    const ended = new Promise((done) => child.once("exit", done));
    try {
      const paths = names.map((name) => `dir/${name}`);
      for (let look = 0; look < 12; look += 1) {
        const changes = await before.changes(paths);
        expect(JSON.stringify(changes)).not.toContain('"outside"');
      }
    } finally {
      writeFileSync(stop, "");
      await ended;
    }
  }, 60_000);

  it("are found also for a name that is a link at one moment and a folder at the next", async () => {
    const stop = join(kept, "stop");
    const turns =
      'until [ -e "$2" ]; do ln -s "$1" name; rm name; mkdir name; rmdir name; done 2>/dev/null';
    const child = spawn("/bin/sh", ["-c", turns, "sh", out, stop], { cwd: root, stdio: "ignore" });
    const ended = new Promise((done) => child.once("exit", done));
    const seen = new Set<string>();
    try {
      // Enough looks that one of them falls between the look at the link and the look at where it leads.
      for (let look = 0; look < 3_000; look += 1)
        seen.add((await inFolder(root, "name", 100)).kind);
    } finally {
      writeFileSync(stop, "");
      await ended;
    }
    for (const kind of ["nothing", "folder", "link"]) expect(seen).toContain(kind);
  });

  it("say why they cannot be shown, and leave nothing behind, when one file ends the look in the middle", async () => {
    const own = join(kept, "tmp");
    mkdirSync(own);
    vi.stubEnv("TMPDIR", own);
    const base = git("rev-parse", "HEAD").toString().trim();
    const names = Array.from({ length: 24 }, (_, at) => `n${at}.txt`);
    for (const name of names) put(name, "x\n");
    const before = Before.clean(root, base);
    // Nothing on a disk has this name. The other files are copied at the same time, each time a little further.
    for (let look = 0; look < 30; look += 1)
      await expect(before.changes([`n1${look % 10}\0`, ...names])).rejects.toThrow(/null bytes/);
    expect(readdirSync(own)).toEqual([]);
  });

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
