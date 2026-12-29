/**
 * The copy of a task in which nothing was changed goes at the end of the task, with its branch, and the conversation goes on in a new one
 * (plan §8.3, H9). Git, the kernel, the sandbox and the files are the real ones; only the model is played.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../tools/test/support/rules.ts";
import { copyFor, noteReady } from "../src/work/copy.ts";
import { copiesThere, leaveCopy, leaveCopyOf } from "../src/work/leave-copy.ts";
import { projectAt } from "../src/work/project.ts";
import { startProgram, untilNobodyAsks } from "./support/cut-off.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await closeReplays();
  await shop.close();
});

const commit = (words: string) =>
  shop.git("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", words);
const ignoreCache = () => {
  writeFileSync(shop.inProject(".gitignore"), "cache/\nnode_modules/\n");
  shop.git("add", ".gitignore");
  commit("ignore");
};
const task = async (...words: string[]) => {
  const ran = await shop.cli(["run", ...words]);
  const [, folder = ""] = /works in (.+) on the branch/u.exec(ran.err) ?? [];
  return { ...ran, folder };
};
const branches = () => shop.git("branch", "--list", `${BRAND.command}/*`).trim();
const GONE = "nothing was changed, so its copy is gone again";

describe("the copy of a task", () => {
  it("goes with its branch when the task has only answered a question", async () => {
    await shop.scene([says(text("Ένα πρόγραμμα."))]);
    const ran = await task("Τι κάνει το project;", "-m", "worktree");
    expect([ran.exit, ran.folder === ""]).toEqual([0, false]);
    expect(ran.err).toContain(GONE);
    expect([existsSync(ran.folder), branches()]).toEqual([false, ""]);
    expect(shop.git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("goes also when it got the folders that the owner has named, and those of the project stay", async () => {
    await shop.scene([says(text("Ένα πρόγραμμα."))]);
    ignoreCache();
    mkdirSync(shop.inProject("node_modules/dep"), { recursive: true });
    writeFileSync(shop.inProject("node_modules/dep/index.js"), "1\n");
    await shop.cli(["copies", "node_modules"]);
    const ran = await task("Τι κάνει το project;", "-m", "worktree");
    expect(ran.err).toContain(GONE);
    expect([existsSync(ran.folder), branches()]).toEqual([false, ""]);
    expect(existsSync(shop.inProject("node_modules/dep/index.js"))).toBe(true);
  });

  it("stays when it has a new file, and when git ignores the file that the task has made", async () => {
    await shop.scene([
      writes("b.txt", "νέο\n"),
      says(text("Έγινε.")),
      bash("mkdir -p cache && echo 1 > cache/x"),
      says(text("Έγινε.")),
      says(text("Ένα αρχείο.")),
    ]);
    ignoreCache();
    const first = await task("Γράψε το b.txt", "-m", "worktree", "--no-check");
    expect(first.err).not.toContain(GONE);
    expect(readFileSync(join(first.folder, "b.txt"), "utf8")).toBe("νέο\n");
    new OwnerRules(shop.at.home).command("allow", ["mkdir"]).command("allow", ["echo"]);
    const second = await task("Γέμισε την cache", "-m", "worktree", "--no-check");
    expect(second.err).not.toContain(GONE);
    expect(readFileSync(join(second.folder, "cache/x"), "utf8")).toBe("1\n");
    // A question after it has written nothing, and the file of the task before is still there.
    const third = await task("Τι έφτιαξες;", "--continue", "--no-check");
    expect([third.exit, third.err.includes(GONE)]).toEqual([0, false]);
    expect(readFileSync(join(second.folder, "cache/x"), "utf8")).toBe("1\n");
  });

  it("gets a new one when the conversation goes on to change something, and the project is left alone", async () => {
    await shop.scene([
      says(text("Ένα πρόγραμμα.")),
      writes("b.txt", "νέο\n"),
      says(text("Έγινε.")),
      writes("c.txt", "κι άλλο\n"),
      says(text("Έγινε.")),
    ]);
    const first = await task("Τι κάνει το project;", "-m", "worktree");
    expect(existsSync(first.folder)).toBe(false);
    const second = await task("Γράψε το b.txt", "--continue", "-m", "worktree", "--no-check");
    expect(second.exit, second.err).toBe(0);
    expect([second.folder === "", second.folder === first.folder]).toEqual([false, false]);
    expect(readFileSync(join(second.folder, "b.txt"), "utf8")).toBe("νέο\n");
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    // From here on it is the copy of the conversation, as before.
    const third = await task("Και τώρα;", "--continue", "--no-check");
    expect([third.exit, third.folder]).toEqual([0, ""]);
    expect(readFileSync(join(second.folder, "c.txt"), "utf8")).toBe("κι άλλο\n");
    const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 10 });
    expect(sessions).toHaveLength(1);
  });

  it("that stays is named by the command copies, with what is in it and the words that take it away", async () => {
    await shop.scene([writes("b.txt", "νέο\n"), says(text("Έγινε."))]);
    expect((await shop.cli(["copies"])).out).not.toContain("git worktree remove");
    const { folder } = await task("Γράψε το b.txt", "-m", "worktree", "--no-check");
    const said = await shop.cli(["copies"]);
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain(`${basename(folder)}: 1 changed file in no commit`);
    expect(said.out).toContain("git worktree remove --force");
    const listed = await shop.cli(["copies", "--json"]);
    const branch = `${BRAND.command}/${basename(folder)}`;
    expect(listed.json()).toMatchObject({ there: [{ folder, branch, changed: 1, commits: 0 }] });
  });

  it("stays when the task has changed a file in a folder that the owner has named, and copies says that something is there", async () => {
    await shop.scene([bash("echo 2 > cache/x"), says(text("Έγινε."))]);
    ignoreCache();
    mkdirSync(shop.inProject("cache"));
    writeFileSync(shop.inProject("cache/x"), "1\n");
    await shop.cli(["copies", "cache"]);
    new OwnerRules(shop.at.home).command("allow", ["echo"]);
    const ran = await task("Γέμισε την cache", "-m", "worktree", "--no-check");
    expect(ran.err).not.toContain(GONE);
    expect(readFileSync(join(ran.folder, "cache/x"), "utf8")).toBe("2\n");
    const said = await shop.cli(["copies"]);
    expect(said.out).toContain(`${basename(ran.folder)}: files that git status does not show`);
    expect(said.out).not.toContain("nothing of its own");
  });

  it("stays as long as another conversation works in it", async () => {
    await shop.scene([says(text("Ένα πρόγραμμα."))], { sleep: untilNobodyAsks });
    const { project, folder } = await copyFor(await projectAt(shop.root, shop.env), "x", shop.env);
    await noteReady(folder);
    const { system } = shop.at;
    const { session_id } = await system.call("ledger.session_create", {
      ...{ session_id: "conversation-one", surface: "tui", mode: "plan", model_profile: "none" },
      ...{ project_id: project.ref.project_id, repo_root: shop.root, worktree_path: folder },
    });
    const leaves = () =>
      leaveCopyOf(system, { session_id, folder }, { appHome: shop.at.home, env: shop.env });
    const other = startProgram(shop, ["run", "Τι κάνει;", "-C", folder]);
    try {
      const open = async () => (await system.call("run.list", { open: true })).runs.length;
      await expect.poll(open, { timeout: 60_000 }).toBe(1);
      expect([await leaves(), existsSync(folder)]).toEqual([false, true]);
    } finally {
      other.child.kill("SIGINT");
      await other.gone;
    }
    expect([await leaves(), existsSync(folder)]).toEqual([true, false]);
  });

  it("is missed by no fork, with the files of its turn or without them", async () => {
    await shop.scene([says(text("Ένα πρόγραμμα.")), says(text("Δύο."))]);
    await task("Τι κάνει το project;", "-m", "worktree");
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const id = runs[0]?.run_id ?? "";
    const plain = await shop.cli(["fork", id]);
    expect([plain.exit, plain.screen.includes("not there any more")]).toEqual([0, false]);
    const whole = await shop.cli(["fork", id, "--files"]);
    expect(whole.exit, whole.err).toBe(0);
    const [, session = ""] = /--session (\S+)/u.exec(whole.screen) ?? [];
    const next = await task("Και τώρα;", "--session", session);
    expect(next.exit, next.err).toBe(0);
  });

  it("is still asked for by a conversation when somebody else has taken the folder away and its branch is there", async () => {
    await shop.scene([writes("b.txt", "νέο\n"), says(text("Έγινε."))]);
    const first = await task("Γράψε το b.txt", "-m", "worktree", "--no-check");
    shop.git("worktree", "remove", "--force", first.folder);
    const second = await task("Και τώρα;", "--continue");
    expect(second.exit).not.toBe(0);
    expect(second.err).toContain(`${basename(first.folder)} is no folder`);
  });
});

describe("a copy at the end of a task", () => {
  beforeEach(async () => {
    await shop.scene([says(text("κανείς δεν ρωτά"))]);
  });
  const made = async (name: string) => {
    const project = await projectAt(shop.root, shop.env);
    return copyFor(project, name, shop.env);
  };
  const leaves = (folder: string) =>
    leaveCopy({ home: shop.root, folder }, { appHome: shop.at.home, env: shop.env });

  it("stays with a commit of its own, and goes when that commit is in the project too", async () => {
    const { folder, branch } = await made("one");
    writeFileSync(join(folder, "c.txt"), "1\n");
    const at = ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@localhost"];
    shop.git(...at, "add", "c.txt");
    shop.git(...at, "commit", "--quiet", "-m", "c");
    expect([await leaves(folder), existsSync(folder)]).toEqual([false, true]);
    shop.git("merge", "--quiet", "--ff-only", branch);
    expect([await leaves(folder), existsSync(folder), branches()]).toEqual([true, false, ""]);
  });

  it("stays with a commit that only the branch of a helper has too", async () => {
    const { folder, branch } = await made("whole");
    writeFileSync(join(folder, "c.txt"), "1\n");
    const at = ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@localhost"];
    shop.git(...at, "add", "c.txt");
    shop.git(...at, "commit", "--quiet", "-m", "c");
    shop.git("branch", `${branch}-rest-1`, branch);
    expect([await leaves(folder), existsSync(folder)]).toEqual([false, true]);
    const [kept] = await copiesThere(shop.root, { appHome: shop.at.home, env: shop.env });
    expect([kept?.branch, kept?.commits]).toEqual([branch, 1]);
  });

  it("goes also when the project has moved to another branch meanwhile", async () => {
    const { folder } = await made("two");
    shop.git("checkout", "--quiet", "--orphan", "other");
    commit("begin anew");
    expect([await leaves(folder), existsSync(folder)]).toEqual([true, false]);
    expect(branches()).toBe("");
  });

  it("stays with a file that the person has put there and git ignores, also when it was made before that word was known", async () => {
    ignoreCache();
    for (const isMarked of [true, false]) {
      const { folder } = await made(isMarked ? "three" : "four");
      mkdirSync(join(folder, "cache"));
      writeFileSync(join(folder, "cache/brought"), "1\n");
      if (isMarked) await noteReady(folder);
      writeFileSync(join(folder, "cache/mine"), "1\n");
      expect([await leaves(folder), existsSync(join(folder, "cache/mine"))]).toEqual([false, true]);
    }
  });

  it("goes with what was there when it was ready, and with what a tool keeps for itself in its folder", async () => {
    ignoreCache();
    const { folder } = await made("five");
    mkdirSync(join(folder, "node_modules/dep"), { recursive: true });
    writeFileSync(join(folder, "node_modules/dep/index.js"), "1\n");
    await noteReady(folder);
    mkdirSync(join(folder, "node_modules/.cache"));
    writeFileSync(join(folder, "node_modules/.cache/x"), "1\n");
    expect([await leaves(folder), existsSync(folder)]).toEqual([true, false]);
    // A person who has changed what a tool has brought wants to see it again.
    const { folder: other } = await made("six");
    mkdirSync(join(other, "node_modules/dep"), { recursive: true });
    await noteReady(other);
    writeFileSync(join(other, "node_modules/dep/index.js"), "2\n");
    expect([await leaves(other), existsSync(other)]).toEqual([false, true]);
  });

  it.each(["cache", "node_modules/mine"])(
    "stays with a folder that the person has moved into it, although every file of it is older: %s",
    async (name) => {
      ignoreCache();
      const theirs = join(dirname(shop.root), "results");
      mkdirSync(join(theirs, "deep"), { recursive: true });
      writeFileSync(join(theirs, "deep/of-a-week"), "1\n");
      const { folder } = await made("eight");
      mkdirSync(join(folder, "node_modules/.cache"), { recursive: true });
      await noteReady(folder);
      renameSync(theirs, join(folder, name));
      const [isGone, isThere] = [
        await leaves(folder),
        existsSync(join(folder, name, "deep/of-a-week")),
      ];
      expect([isGone, isThere]).toEqual([false, true]);
    },
  );

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "stays with a file that git was told not to look at: %s",
    async (word) => {
      const { folder } = await made("seven");
      await noteReady(folder);
      shop.git("-C", folder, "update-index", word, "a.txt");
      writeFileSync(join(folder, "a.txt"), "του ανθρώπου\n");
      expect([await leaves(folder), existsSync(folder)]).toEqual([false, true]);
      expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("του ανθρώπου\n");
    },
  );

  it("is only ever a folder that this program has made beside the project", async () => {
    const beside = join(dirname(shop.root), "mine");
    // Also when the person has given their own copy such a branch.
    const branch = `${BRAND.command}/mine`;
    shop.git("worktree", "add", "--quiet", "-b", branch, beside);
    expect([await leaves(beside), existsSync(beside)]).toEqual([false, true]);
    expect([await leaves(shop.root), existsSync(shop.root)]).toEqual([false, true]);
    shop.git("worktree", "remove", beside);
  });
});

describe("the copy of a conversation on the screen", () => {
  const open = async () => {
    const at = new Opened(shop);
    onTestFinished(async () => {
      await at.desk.close(5_000);
      await at.kernel.close();
    });
    await at.desk.look();
    return at;
  };
  const folderOf = (at: Opened) => at.desk.choices.last?.contract.project.root ?? "";

  it("stays while the person goes on with it, and goes when they leave and nothing was changed", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο.")), says(text("Τρία."))]);
    const at = await open();
    await at.desk.submit("/mode worktree");
    await at.desk.submit("Τι κάνει το project;");
    const folder = folderOf(at);
    expect([basename(folder) === basename(shop.root), existsSync(folder)]).toEqual([false, true]);
    await at.desk.submit("Και τι άλλο;");
    expect(folderOf(at)).toBe(folder);
    const id = at.desk.sessionId ?? "";
    expect(await at.desk.close(5_000)).toBe(true);
    expect([existsSync(folder), branches()]).toEqual([false, ""]);
    // Whoever comes back later goes on, and what works in a copy gets a new one.
    const later = await open();
    await later.desk.goTo(id);
    expect(folderOf(later)).toBe(shop.root);
    await later.desk.submit("/mode worktree");
    // Words that wait for their turn begin a task in another way than those that are typed now.
    await later.desk.queue("Συνέχισε");
    await until(() => later.desk.task === null && later.of("receipt").length > 0);
    expect([folderOf(later) === shop.root, folderOf(later) === folder]).toEqual([false, false]);
    expect(existsSync(folderOf(later))).toBe(true);
  });

  it("goes when another conversation begins, and stays when it has a change", async () => {
    await shop.scene([
      says(text("Ένα.")),
      writes("b.txt", "νέο\n"),
      says(text("Έγινε.")),
      says(text("Τρία.")),
    ]);
    const at = await open();
    await at.desk.submit("/mode worktree");
    await at.desk.submit("Τι κάνει το project;");
    const asked = folderOf(at);
    await at.desk.leaveConversation();
    expect(existsSync(asked)).toBe(false);
    await at.desk.submit("Γράψε το b.txt");
    const changed = folderOf(at);
    await at.desk.leaveConversation();
    expect(readFileSync(join(changed, "b.txt"), "utf8")).toBe("νέο\n");
  });
});
