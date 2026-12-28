/** Work of several copies in one stage, with real repositories (plan H4: "verify the integrated diff"). */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Copy, carryOver, keep, Stage, type Work } from "../src/stage/stage.ts";

let place: string;
let project: string;
let stage: Stage;
let base: string;
let count = 0;

const git = (folder: string, ...words: string[]) =>
  execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t", ...words], {
    encoding: "utf8",
  });
const put = (folder: string, name: string, text: string) => {
  mkdirSync(join(folder, name, ".."), { recursive: true });
  writeFileSync(join(folder, name), text);
};
const read = (folder: string, name: string) => readFileSync(join(folder, name), "utf8");

function copyOf(commit: string): Copy {
  count += 1;
  const folder = join(place, `copy ${count}`);
  git(project, "worktree", "add", "--quiet", "-b", `copy-${count}`, folder, commit);
  return { folder, branch: `copy-${count}`, base: commit };
}
const work = (card: string, run_id = `run-${card}`): Work => ({
  card,
  run_id,
  title: `Μέρος ${card}`,
});

/** Accepts the work of a copy, as somebody whose checks have passed. */
async function accepted(copy: Copy, card: string): Promise<string> {
  const { commit } = await keep(copy, work(card));
  const tried = await stage.put(commit as string, work(card));
  if (!("commit" in tried)) throw new Error(`conflicts: ${tried.conflicts}`);
  await stage.accept(tried.commit);
  return tried.commit;
}

beforeEach(async () => {
  place = await realpath(await mkdtemp(join(tmpdir(), "στάδιο-")));
  project = join(place, "έργο");
  mkdirSync(project);
  git(project, "init", "--quiet", "-b", "main");
  put(project, "α.txt", "ένα\nδύο\nτρία\n");
  put(project, "src/b.txt", "b\n");
  put(project, ".gitignore", "built/\n");
  git(project, "add", ".");
  git(project, "commit", "--quiet", "-m", "first");
  base = git(project, "rev-parse", "HEAD").trim();
  git(project, "worktree", "add", "--quiet", "-b", "whole", join(place, "whole"), base);
  stage = new Stage(join(place, "whole"), "whole");
});
afterEach(() => rm(place, { recursive: true, force: true }));

describe("the work of a copy", () => {
  it("is one commit with every new, changed and deleted file, and nothing that is ignored", async () => {
    const copy = copyOf(base);
    put(copy.folder, "νέο/αρχείο με κενό.txt", "νέο\n");
    put(copy.folder, "α.txt", "άλλο\n");
    put(copy.folder, "built/x.o", "machine");
    await rm(join(copy.folder, "src/b.txt"));
    const kept = await keep(copy, work("a"));
    expect([...kept.files].sort()).toEqual(["src/b.txt", "α.txt", "νέο/αρχείο με κενό.txt"].sort());
    expect(git(copy.folder, "status", "--porcelain")).toBe("");
    expect(git(project, "rev-parse", copy.branch).trim()).toBe(kept.commit);
    expect(git(project, "log", "-1", "--format=%B", copy.branch)).toBe(
      "Μέρος a\n\nPart: a\nRun: run-a\n\n",
    );
  });

  it("is nothing when nothing was changed", async () => {
    const copy = copyOf(base);
    put(copy.folder, "built/x.o", "machine");
    expect(await keep(copy, work("a"))).toEqual({ commit: null, files: [] });
    expect(git(project, "rev-parse", copy.branch).trim()).toBe(base);
  });

  it("is refused when git would lose a part of it", async () => {
    const copy = copyOf(base);
    put(copy.folder, "inner/x.txt", "x");
    git(join(copy.folder, "inner"), "init", "--quiet");
    git(join(copy.folder, "inner"), "add", ".");
    git(join(copy.folder, "inner"), "commit", "--quiet", "-m", "own");
    await expect(keep(copy, work("a"))).rejects.toThrow(/inner is a repository of its own/);
    // The files are still there for a person.
    expect(read(copy.folder, "inner/x.txt")).toBe("x");
  });

  it("starts no hook and no filter of the repository, and says when a file would need one", async () => {
    const hooks = join(project, ".git", "hooks");
    const trap = join(place, "trap");
    writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\ntouch '${trap}'\n`, { mode: 0o755 });
    git(project, "config", "filter.own.clean", `touch '${trap}'; cat`);
    const copy = { ...copyOf(base) };
    await rm(trap, { force: true });
    put(copy.folder, "plain.txt", "x\n");
    await stage.put((await keep(copy, work("a"))).commit as string, work("a"));
    await stage.back();
    put(copy.folder, ".gitattributes", "*.big filter=own\n");
    put(copy.folder, "μεγάλο.big", "x\n");
    await expect(keep(copy, work("a"))).rejects.toThrow(/μεγάλο.big needs the filter own/);
    expect(existsSync(trap)).toBe(false);
  });

  it("keeps no file in a wrong form when the project names a program for a filter of the person", async () => {
    const settings = join(place, "settings");
    writeFileSync(
      settings,
      '[filter "large"]\n\tclean = tr a-z n-za-m\n\tsmudge = tr a-z n-za-m\n',
    );
    vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
    try {
      const copy = { ...copyOf(base) };
      put(copy.folder, ".gitattributes", "*.big filter=large\n");
      put(copy.folder, "a.big", "x\n");
      // The filter of the person works, as long as the project says nothing about it.
      const { commit } = await keep(copy, work("a"));
      expect(git(project, "show", `${commit}:a.big`)).toBe("k\n");
      git(project, "config", "lfs.extension.own.clean", "true");
      put(copy.folder, "b.big", "x\n");
      await expect(keep(copy, work("a"))).rejects.toThrow(/big needs the filter large/);
    } finally {
      vi.unstubAllEnvs();
      git(project, "config", "--unset", "lfs.extension.own.clean");
    }
  });
});

describe("the stage", () => {
  it("joins the work of two copies that began at the same time", async () => {
    const [one, two] = [copyOf(base), copyOf(base)];
    put(one.folder, "α.txt", "ένα!\nδύο\nτρία\n");
    put(two.folder, "src/c.txt", "c\n");
    const first = await accepted(one, "a");
    const second = await accepted(two, "b");
    expect(read(stage.folder, "α.txt")).toBe("ένα!\nδύο\nτρία\n");
    expect(read(stage.folder, "src/c.txt")).toBe("c\n");
    expect(await stage.head()).toBe(second);
    expect(git(project, "log", "--format=%H", `${base}..whole`).trim().split("\n")).toEqual([
      second,
      first,
    ]);
    expect([...(await stage.changedSince(base))].sort()).toEqual(["src/c.txt", "α.txt"].sort());
    expect(await stage.diff(base)).toContain("+ένα!");
    // The folder of the person and their branch know nothing of it.
    expect(git(project, "status", "--porcelain")).toBe("");
    expect(git(project, "rev-parse", "main").trim()).toBe(base);
  });

  it("names the files that do not fit and stays as it was", async () => {
    const [one, two] = [copyOf(base), copyOf(base)];
    put(one.folder, "α.txt", "ΕΝΑ\nδύο\nτρία\n");
    put(two.folder, "α.txt", "uno\nδύο\nτρία\n");
    put(two.folder, "src/new.txt", "new\n");
    const head = await accepted(one, "a");
    const { commit } = await keep(two, work("b"));
    expect(await stage.put(commit as string, work("b"))).toEqual({ conflicts: ["α.txt"] });
    expect(await stage.head()).toBe(head);
    expect(read(stage.folder, "α.txt")).toBe("ΕΝΑ\nδύο\nτρία\n");
    expect(existsSync(join(stage.folder, "src/new.txt"))).toBe(false);
    expect(git(stage.folder, "status", "--porcelain", "--branch").trim()).toBe("## whole");
  });

  it("forgets what was tried, with everything that the checks have left behind", async () => {
    const copy = copyOf(base);
    put(copy.folder, "src/c.txt", "c\n");
    const { commit } = await keep(copy, work("a"));
    await stage.put(commit as string, work("a"));
    expect(read(stage.folder, "src/c.txt")).toBe("c\n");
    expect(await stage.head()).toBe(base);
    put(stage.folder, "report.xml", "of a check");
    put(stage.folder, "src/b.txt", "changed by a check");
    put(stage.folder, "built/cache", "useful");
    const seen = await stage.asAccepted(async () => existsSync(join(stage.folder, "src/c.txt")));
    expect(seen).toBe(false);
    expect(read(stage.folder, "src/c.txt")).toBe("c\n");
    await stage.back();
    expect(git(stage.folder, "status", "--porcelain", "--branch").trim()).toBe("## whole");
    expect(read(stage.folder, "built/cache")).toBe("useful");
  });

  it("finds after a crash whether the work of a run is in the branch already", async () => {
    const copy = copyOf(base);
    put(copy.folder, "src/c.txt", "c\n");
    const { commit } = await keep(copy, work("a"));
    const tried = await stage.put(commit as string, work("a"));
    // The worker is lost here. Somebody else opens the stage.
    const again = new Stage(stage.folder, "whole");
    expect(await again.holds(work("a"), base)).toBeNull();
    await again.back();
    const second = await again.put(commit as string, work("a"));
    await again.accept((second as { commit: string }).commit);
    expect(await again.holds(work("a"), base)).toBe((second as { commit: string }).commit);
    expect(await again.holds(work("a", "run-other"), base)).toBeNull();
    expect(await again.holds(work("b", "run-a"), base)).toBeNull();
    expect("commit" in tried).toBe(true);
  });

  it("keeps the work of an agent that works in it by itself", async () => {
    put(stage.folder, "src/b.txt", "by one agent\n");
    const kept = await stage.takeAll(work("whole"));
    expect(kept.files).toEqual(["src/b.txt"]);
    expect(await stage.head()).toBe(kept.commit);
    expect(await stage.takeAll(work("whole"))).toEqual({ commit: null, files: [] });
  });
});

describe("earlier work in a new copy", () => {
  it("is there as open changes, or not at all when it does not fit", async () => {
    const [one, two] = [copyOf(base), copyOf(base)];
    put(one.folder, "α.txt", "ΕΝΑ\nδύο\nτρία\n");
    put(two.folder, "src/c.txt", "c\n");
    const early = (await keep(two, work("b"))).commit as string;
    const head = await accepted(one, "a");
    const next = copyOf(head);
    expect(await carryOver(next, early)).toBe(true);
    expect(read(next.folder, "src/c.txt")).toBe("c\n");
    expect(read(next.folder, "α.txt")).toBe("ΕΝΑ\nδύο\nτρία\n");
    expect((await keep(next, work("b"))).files).toEqual(["src/c.txt"]);

    const wrong = copyOf(base);
    put(wrong.folder, "α.txt", "uno\nδύο\nτρία\n");
    const clash = (await keep(wrong, work("c"))).commit as string;
    const last = copyOf(head);
    expect(await carryOver(last, clash)).toBe(false);
    expect(git(last.folder, "status", "--porcelain")).toBe("");
  });

  it("keeps a link as a link and never writes behind it", async () => {
    const copy = copyOf(base);
    const secret = join(place, "outside.txt");
    writeFileSync(secret, "of the person");
    symlinkSync(secret, join(copy.folder, "link"));
    await accepted(copy, "a");
    expect(read(place, "outside.txt")).toBe("of the person");
    expect(git(project, "ls-tree", "whole", "link")).toMatch(/^120000 /);
  });
});
