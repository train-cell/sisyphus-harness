/** The state of a real repository, with names that git would write in another way. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitIn, readGit } from "../../src/git.ts";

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
