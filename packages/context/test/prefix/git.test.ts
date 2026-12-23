/** The state of a real repository, with names that git would write in another way. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
});
