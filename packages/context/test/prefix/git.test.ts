/** The state of a real repository, with names that git would write in another way. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type GitRunner, gitIn, readGit, SharedLook } from "../../src/git.ts";

let folder = "";
const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
    {
      encoding: "utf8",
    },
  );

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "ctx-git-"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("git that goes on for ever", () => {
  // It waits for somebody who writes into the pipe, and nobody does.
  const waits = (name: string) => {
    const pipe = join(folder, name);
    execFileSync("mkfifo", [pipe]);
    return ["diff", "--no-index", "--", "/dev/null", pipe];
  };
  const isThere = (name: string) =>
    execFileSync("ps", ["-axo", "args="], { encoding: "utf8" }).includes(join(folder, name));

  it("is ended after its time, and the error says so", async () => {
    const asked = gitIn(folder, { timeout: 300 })(waits("late"));
    await expect(asked).rejects.toThrow("git gave no answer within 0.3 s");
    await expect.poll(() => isThere("late")).toBe(false);
  });

  it("is ended when nobody waits for it any more", async () => {
    const end = new AbortController();
    const asked = gitIn(folder, { signal: end.signal })(waits("left"));
    await expect.poll(() => isThere("left")).toBe(true);
    end.abort();
    await expect(asked).rejects.toThrow(/abort/i);
    await expect.poll(() => isThere("left")).toBe(false);
  });
});

describe("the state of a repository", () => {
  it("is null for a folder without one, and an error is no state", async () => {
    expect(await readGit(gitIn(folder))).toBeNull();
    await expect(readGit(gitIn(join(folder, "missing")))).rejects.toThrow();
  });

  it("names branch, commit and every changed file as it is written on the disk", async () => {
    git("init", "-q", "-b", "διόρθωση/σύνολα");
    expect(await readGit(gitIn(folder))).toEqual({
      branch: "διόρθωση/σύνολα",
      head: null,
      changed: [],
    });
    for (const name of ["a.txt", "παλιό όνομα.md", "gone.txt"])
      writeFileSync(join(folder, name), `${name}\n`);
    git("add", "-A");
    git("commit", "-qm", "first");
    const head = git("rev-parse", "HEAD").trim();
    expect(await readGit(gitIn(folder))).toEqual({ branch: "διόρθωση/σύνολα", head, changed: [] });

    writeFileSync(join(folder, "a.txt"), "changed\n");
    writeFileSync(join(folder, "νέο αρχείο.txt"), "x");
    renameSync(join(folder, "παλιό όνομα.md"), join(folder, "νέο όνομα.md"));
    rmSync(join(folder, "gone.txt"));
    git("add", "-A");
    const state = await readGit(gitIn(folder));
    expect(state?.changed).toEqual(
      ["a.txt", "gone.txt", "νέο αρχείο.txt", "νέο όνομα.md", "παλιό όνομα.md"].sort(),
    );
    git("commit", "-qm", "second");
    git("checkout", "-q", "--detach");
    expect((await readGit(gitIn(folder)))?.branch).toBeNull();
  });

  it("is read without starting a program that the repository names", async () => {
    // A folder that somebody sent may bring its own settings.
    const trap = join(folder, ".git", "ran");
    for (const name of ["x", "a=b"]) {
      git("config", `filter.${name}.clean`, `touch '${trap}'; cat`);
      git("config", `filter.${name}.required`, "true");
    }
    git("config", "core.fsmonitor", `touch '${trap}'; false`);
    writeFileSync(join(folder, ".gitattributes"), "*.txt filter=x\n*.md filter=a=b\n");
    writeFileSync(join(folder, "a.txt"), "changed again\n");
    writeFileSync(join(folder, "νέο όνομα.md"), "changed too\n");
    expect((await readGit(gitIn(folder)))?.changed).toEqual(
      [".gitattributes", "a.txt", "νέο όνομα.md"].sort(),
    );
    expect(existsSync(trap)).toBe(false);
  });

  it("is the state of the named folder, also when the program runs inside of a git hook", async () => {
    const head = git("rev-parse", "HEAD").trim();
    process.env.GIT_DIR = join(folder, "elsewhere");
    try {
      expect((await readGit(gitIn(folder)))?.head).toBe(head);
    } finally {
      delete process.env.GIT_DIR;
    }
  });
});

describe("one look for everybody who asks at the same moment", () => {
  const counted = () => {
    let asked = 0;
    const runner: GitRunner = async () => {
      asked += 1;
      return `# branch.oid ${"a".repeat(40)}\0# branch.head main\0? file ${asked}\0`;
    };
    return { runner, asked: () => asked };
  };

  it("asks git once for three of them, also when they ask together", async () => {
    const { runner, asked } = counted();
    const look = new SharedLook(runner);
    const [first, second] = await Promise.all([look.read(), look.read()]);
    expect([await look.read(), second]).toEqual([first, first]);
    expect(asked()).toBe(1);
  });

  it("looks again after a tool, which may have changed a file", async () => {
    const { runner, asked } = counted();
    const look = new SharedLook(runner);
    await look.read();
    look.forget();
    expect((await look.read())?.changed).toEqual(["file 2"]);
    expect(asked()).toBe(2);
  });

  it("does not keep a look that began before the tool ended", async () => {
    const { runner } = counted();
    const look = new SharedLook(runner);
    const early = look.read();
    look.forget();
    const late = look.read();
    expect([(await early)?.changed, (await late)?.changed]).toEqual([["file 1"], ["file 2"]]);
    expect((await look.read())?.changed).toEqual(["file 2"]);
  });

  it("looks again after a second, because the person works there too", async () => {
    let now = 5;
    const { runner, asked } = counted();
    const look = new SharedLook(runner, () => now);
    await look.read();
    now += 999;
    await look.read();
    expect(asked()).toBe(1);
    now += 1;
    await look.read();
    expect(asked()).toBe(2);
  });

  it("can look ahead while something else is written, once at a time", async () => {
    let asked = 0;
    const waiting: (() => void)[] = [];
    const look = new SharedLook(async () => {
      asked += 1;
      const mine = `? file ${asked}\0`;
      await new Promise<void>((done) => waiting.push(done));
      return mine;
    });
    look.ahead();
    look.forget();
    look.ahead();
    // The second one waits for whoever needs it: a large repository is not asked by many at once.
    expect(asked).toBe(1);
    const needed = look.read();
    expect(asked).toBe(2);
    for (const done of waiting) done();
    expect((await needed)?.changed).toEqual(["file 2"]);
    look.forget();
    look.ahead();
    expect(asked).toBe(3);
    waiting.at(-1)?.();
    expect((await look.read())?.changed).toEqual(["file 3"]);
    expect(asked).toBe(3);
  });

  it("does not keep an error", async () => {
    let isBroken = true;
    const { runner } = counted();
    const look = new SharedLook(async (args) => {
      if (isBroken) throw new Error("git is broken");
      return runner(args);
    });
    await expect(look.read()).rejects.toThrow("git is broken");
    isBroken = false;
    expect((await look.read())?.branch).toBe("main");
  });
});
