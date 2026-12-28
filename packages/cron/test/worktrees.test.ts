import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Worktrees } from "../src/worktrees.ts";
import { git, makeRepo } from "./support/repo.ts";

let base: string;
let repo: string;
let worktrees: Worktrees;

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
  repo = makeRepo(base);
  worktrees = new Worktrees(join(base, "copies", "of jobs"));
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

  it("is for nobody else on this computer, because it is a copy of the project", async () => {
    await worktrees.open("exec-9", repo);
    expect(statSync(join(base, "copies", "of jobs")).mode & 0o777).toBe(0o700);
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

  it("starts no program that the project names, neither for the copy nor for the changes in it", async () => {
    // A folder that somebody sent may bring its own settings.
    const ran = join(base, "ran");
    const evil = join(base, "evil.sh");
    writeFileSync(evil, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 });
    writeFileSync(join(repo, ".gitattributes"), "docs/*.md filter=own\nbig.txt filter=large\n");
    writeFileSync(join(repo, "big.txt"), "one\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "attributes");
    for (const what of ["clean", "smudge"]) {
      git(repo, "config", `filter.own.${what}`, evil);
      git(repo, "config", `lfs.extension.x.${what}`, evil);
    }
    // stands in: git-lfs as the person has set it up. It starts what the repository names in `lfs.extension`, and
    // on the way to the text of a file, unless it is told to leave that.
    const home = join(base, "home");
    mkdirSync(home);
    const filter = join(base, "large.sh");
    const way = "$(git config core.sshCommand) < /dev/null; echo got; exit";
    const gets = `[ "$1$GIT_LFS_SKIP_SMUDGE" = smudge ] && { ${way}; }`;
    const each = 'program=$(git config "lfs.extension.x.$1") && exec "$program"';
    writeFileSync(filter, `#!/bin/sh\n${each}\n${gets}\ncat\n`, { mode: 0o755 });
    const words = `[filter "large"]\n\tclean = ${filter} clean\n\tsmudge = ${filter} smudge\n`;
    writeFileSync(join(home, ".gitconfig"), words);
    vi.stubEnv("HOME", home);
    try {
      const { path, revision } = await worktrees.open("exec-f", repo);
      expect(existsSync(ran)).toBe(false);
      writeFileSync(join(path, "docs", "a.md"), "άλλη γραμμή\n");
      writeFileSync(join(path, "big.txt"), "two\n");
      const { changes, patch } = await closed("exec-f", repo, revision);
      expect(changes?.files).toBe(2);
      expect(patch.toString()).toContain("+άλλη γραμμή");
      expect(existsSync(ran)).toBe(false);
      git(repo, "config", "--remove-section", "lfs.extension.x");
      const big = async (name: string) =>
        readFileSync(join((await worktrees.open(name, repo)).path, "big.txt"), "utf8");
      expect(await big("exec-g")).toBe("got\n");
      git(repo, "config", "core.sshCommand", evil);
      expect(await big("exec-h")).toBe("one\n");
      expect(existsSync(ran)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
