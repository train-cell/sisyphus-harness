import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Worktrees } from "../src/worktrees.ts";

const AUTHOR = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
let base: string;
let repo: string;
let worktrees: Worktrees;

const git = (folder: string, ...args: string[]): string =>
  execFileSync("git", ["-C", folder, ...AUTHOR, ...args], { encoding: "utf8" }).trim();

/** Closes a worktree and gives the patch itself. */
async function closed(name: string, root: string, revision: string) {
  let patch: Buffer = Buffer.alloc(0);
  const changes = await worktrees.close(name, root, revision, async (given) => {
    patch = given;
    return "kept";
  });
  return { changes, patch };
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "cron-tree-")));
  repo = join(base, "έργο με κενά");
  mkdirSync(join(repo, "docs"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "docs", "a.md"), "πρώτη γραμμή\n");
  writeFileSync(join(repo, ".gitignore"), "out/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  worktrees = new Worktrees(join(base, "app", "worktrees"));
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("the worktree of a job", () => {
  it("holds the last commit, and leaves the folder of the person alone", async () => {
    writeFileSync(join(repo, "docs", "a.md"), "μισή δουλειά του ανθρώπου\n");
    const tree = await worktrees.open("exec-1", repo);
    expect(tree.revision).toBe(git(repo, "rev-parse", "HEAD"));
    expect(readFileSync(join(tree.path, "docs", "a.md"), "utf8")).toBe("πρώτη γραμμή\n");
    writeFileSync(join(tree.path, "docs", "a.md"), "άλλη γραμμή\n");
    await closed("exec-1", repo, tree.revision);
    expect(readFileSync(join(repo, "docs", "a.md"), "utf8")).toBe("μισή δουλειά του ανθρώπου\n");
    expect(git(repo, "status", "--short")).toBe("M docs/a.md");
    expect(git(repo, "branch", "--list")).toBe("* main");
  });

  it("is removed, and its changes come back as a patch that applies", async () => {
    const { path, revision } = await worktrees.open("exec-2", repo);
    writeFileSync(join(path, "docs", "a.md"), "άλλη γραμμή\n");
    writeFileSync(join(path, "νέο.bin"), Buffer.from([0, 1, 2, 255]));
    mkdirSync(join(path, "out"));
    writeFileSync(join(path, "out", "big.log"), "ignored");
    const { patch, changes } = await closed("exec-2", repo, revision);
    expect(changes).toEqual({ files: 2, patch: "kept" });
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
    writeFileSync(join(base, "job.patch"), patch);
    git(repo, "apply", join(base, "job.patch"));
    expect(readFileSync(join(repo, "docs", "a.md"), "utf8")).toBe("άλλη γραμμή\n");
    expect([...readFileSync(join(repo, "νέο.bin"))]).toEqual([0, 1, 2, 255]);
    expect(existsSync(join(repo, "out"))).toBe(false);
  });

  it("gives the commits of the job in the patch too", async () => {
    const { path, revision } = await worktrees.open("exec-3", repo);
    writeFileSync(join(path, "docs", "b.md"), "νέο\n");
    git(path, "add", "-A");
    git(path, "commit", "-q", "-m", "the job commits");
    const { patch, changes } = await closed("exec-3", repo, revision);
    expect([changes?.files, patch.toString("utf8").includes("+νέο")]).toEqual([1, true]);
  });

  it("without changes keeps nothing, and a worktree that is gone has none", async () => {
    const { path, revision } = await worktrees.open("exec-4", repo);
    const never = () => Promise.reject(new Error("nothing is kept"));
    await expect(worktrees.close("exec-4", repo, revision, never)).resolves.toBeNull();
    expect(existsSync(path)).toBe(false);
    await expect(worktrees.close("exec-4", repo, revision, never)).resolves.toBeNull();
  });

  it("stays when its changes could not be kept", async () => {
    const { path, revision } = await worktrees.open("exec-9", repo);
    writeFileSync(join(path, "docs", "a.md"), "δουλειά μιας ώρας\n");
    const full = () => Promise.reject(new Error("the disk is full"));
    await expect(worktrees.close("exec-9", repo, revision, full)).rejects.toThrow(
      "the disk is full",
    );
    expect(readFileSync(join(path, "docs", "a.md"), "utf8")).toBe("δουλειά μιας ώρας\n");
  });

  it("starts clean when the first start of the same execution died", async () => {
    const first = await worktrees.open("exec-5", repo);
    writeFileSync(join(first.path, "docs", "a.md"), "half\n");
    const again = await worktrees.open("exec-5", repo);
    expect(again).toEqual(first);
    expect(readFileSync(join(again.path, "docs", "a.md"), "utf8")).toBe("πρώτη γραμμή\n");
    // The folder can also be gone while git still knows it.
    rmSync(again.path, { recursive: true });
    await expect(worktrees.open("exec-5", repo)).resolves.toEqual(first);
  });

  it("runs no hook of the repository", async () => {
    const hook = join(repo, ".git", "hooks", "post-checkout");
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\necho ran > "${join(base, "hook-ran")}"\n`, { mode: 0o755 });
    const { revision } = await worktrees.open("exec-6", repo);
    await closed("exec-6", repo, revision);
    expect(existsSync(join(base, "hook-ran"))).toBe(false);
  });

  it("points to the same subfolder when the project is a part of a repository", async () => {
    const part = join(repo, "docs");
    const { path, revision } = await worktrees.open("exec-7", part);
    expect(readdirSync(path)).toEqual(["a.md"]);
    writeFileSync(join(path, "a.md"), "άλλο\n");
    const { changes } = await closed("exec-7", part, revision);
    expect([changes?.files, existsSync(path)]).toEqual([1, false]);
  });

  it("is refused with a reason outside a repository and before the first commit", async () => {
    const plain = join(base, "plain");
    mkdirSync(plain);
    const refused = expect.objectContaining({ code: "ERR_CRON_WORKTREE" });
    await expect(worktrees.open("exec-8", plain)).rejects.toThrow(refused);
    git(plain, "init", "-q");
    await expect(worktrees.open("exec-8", plain)).rejects.toThrow(refused);
    await expect(worktrees.open("exec-8", join(base, "nowhere"))).rejects.toThrow(refused);
  });

  it("takes no name that leaves its folder", async () => {
    for (const name of ["../x", "a/b", "", ".."]) {
      await expect(worktrees.open(name, repo)).rejects.toThrow(
        expect.objectContaining({ code: "ERR_CRON_WORKTREE" }),
      );
    }
  });
});
