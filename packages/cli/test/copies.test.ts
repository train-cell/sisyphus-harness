/**
 * What a copy of a project gets although git does not know it (f-more-2 §2). Git, the kernel, the sandbox and the files are the real ones; only
 * the model is played.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../tools/test/support/rules.ts";
import { fullCopy } from "../src/work/bring.ts";
import { projectAt } from "../src/work/project.ts";
import { flat, partOf, switchOn } from "./support/team.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  put(".gitignore", "node_modules\n.env\ncache/\n");
  shop.git("add", ".gitignore");
  commit("ignore");
});
afterEach(async () => {
  await closeReplays();
  await shop.close();
});

const put = (path: string, content: string) => {
  mkdirSync(dirname(shop.inProject(path)), { recursive: true });
  writeFileSync(shop.inProject(path), content);
};
const commit = (words: string) =>
  shop.git("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", words);
const copies = (...words: string[]) => shop.cli(["copies", ...words]);
const worktrees = () => shop.git("worktree", "list", "--porcelain").match(/^worktree /gmu)?.length;
/** A task in a copy of its own, and where it has worked. */
const inCopy = async (...words: string[]) => {
  const ran = await shop.cli(["run", "Γράψε", "-m", "worktree", ...words]);
  const [, folder = ""] = /works in (.+) on the branch/u.exec(ran.err) ?? [];
  return { ...ran, folder };
};
const config = () => join(shop.at.home, "config", "copies.json");

describe("copies", () => {
  it("loses no name when several are given at the same moment", async () => {
    const names = ["one", "two", "three", "four", "five"].map((name) => `cache/${name}`);
    for (const name of names) put(`${name}/x`, "1\n");
    const said = await Promise.all(names.map((name) => copies(name)));
    expect(said.map(({ exit }) => exit)).toEqual(names.map(() => 0));
    const kept = Object.values(JSON.parse(readFileSync(config(), "utf8"))) as string[][];
    expect(kept.map((all) => [...all].sort())).toEqual([[...names].sort()]);
    // And none comes back that was taken away meanwhile.
    put("node_modules/x", "1\n");
    const both = [copies("--remove", ...names.slice(0, 4)), copies("node_modules")];
    expect((await Promise.all(both)).map(({ exit }) => exit)).toEqual([0, 0]);
    const left = Object.values(JSON.parse(readFileSync(config(), "utf8"))) as string[][];
    expect(left.map((all) => [...all].sort())).toEqual([["cache/five", "node_modules"]]);
  });

  it("keeps the names for this project only, and takes one away again", async () => {
    put("node_modules/dep/index.js", "1\n");
    put("cache/x", "1\n");
    mkdirSync(dirname(config()), { recursive: true });
    writeFileSync(config(), '{"/another/project":["target"]}\n');
    const none = await copies("--json");
    expect(none.json()).toMatchObject({ names: [], missing: ["node_modules"] });
    expect((await copies()).out).toContain(
      `To have it there: ${BRAND.command} copies node_modules`,
    );
    expect((await copies("node_modules", "./cache/", "node_modules")).exit).toBe(0);
    expect((await copies("--json")).json()).toMatchObject({
      project: realpathSync(shop.root),
      names: ["node_modules", "cache"],
      missing: [],
    });
    expect((await copies("--remove", "node_modules", "--json")).json()).toMatchObject({
      names: ["cache"],
    });
    expect((await copies("--remove", "cache")).exit).toBe(0);
    expect(JSON.parse(readFileSync(config(), "utf8"))).toEqual({ "/another/project": ["target"] });
  });

  it("takes nothing that is outside of the project, of git, a key, in a commit, a link, or not there", async () => {
    put("node_modules/dep/index.js", "1\n");
    put(".env", "KEY=1\n");
    symlinkSync("/usr/bin", shop.inProject("cache"));
    const refused = async (name: string, why: string) => {
      const said = await copies(name);
      expect([name, said.exit, said.err]).toEqual([name, 2, expect.stringContaining(why)]);
    };
    await refused("../other", "no place inside of the project");
    await refused("node_modules/../../other", "no place inside of the project");
    await refused("/etc", "no place inside of the project");
    await refused(".", "no place inside of the project");
    await refused(".git/hooks", "what git keeps");
    await refused(".env", "a file with keys");
    await refused("a.txt", "git does not leave it out");
    await refused("cache", "link");
    await refused("target", "it is not there");
    // One wrong name among good ones, and none is kept.
    await refused("--remove", "needs a NAME");
    expect((await copies("node_modules", "target")).exit).toBe(2);
    expect((await copies("--remove", "node_modules")).exit).toBe(2);
    expect(existsSync(config())).toBe(false);
  });
});

describe("a task in a copy", () => {
  it("has what was named, in every folder, and what it changes there changes nothing in the project", async () => {
    put("node_modules/.store/dep/index.js", "eins\n");
    symlinkSync(".store/dep", shop.inProject("node_modules/dep"));
    put("packages/one/a.js", "1\n");
    put("packages/one/node_modules/other/index.js", "two\n");
    shop.git("add", "packages");
    commit("one package");
    expect((await copies("node_modules")).exit).toBe(0);
    await shop.modelSays([
      writes("b.txt", "δύο\n"),
      bash("echo zwei > node_modules/dep/index.js", "c2"),
      says(text("Έτοιμο.")),
    ]);
    const check =
      "grep -q zwei node_modules/dep/index.js && test -f packages/one/node_modules/other/index.js";
    const ran = await inCopy("--check", check, "--wait-minutes", "0");
    expect(ran.err).not.toContain("the copy");
    const dep = "node_modules/.store/dep/index.js";
    expect(existsSync(join(ran.folder, dep)), ran.err).toBe(true);
    expect(readFileSync(shop.inProject(dep), "utf8")).toBe("eins\n");
    expect(realpathSync(join(ran.folder, "node_modules/dep"))).toBe(
      join(realpathSync(ran.folder), "node_modules/.store/dep"),
    );
    expect(existsSync(join(ran.folder, "packages/one/node_modules/other/index.js"))).toBe(true);
  });

  it("can run a test that needs it, and hears of it when nobody has named it", async () => {
    put("node_modules/dep/index.js", "1\n");
    const check = ["--check", "test -f node_modules/dep/index.js"];
    await shop.modelSays([writes("b.txt", "δύο\n"), says(text("Έτοιμο."))]);
    const without = await inCopy(...check);
    expect(without.exit).toBe(1);
    expect(flat(without)).toContain(
      `the copy has no node_modules. To have it there from now on: ${BRAND.command} copies node_modules`,
    );
    expect((await copies("node_modules")).exit).toBe(0);
    await shop.modelSays([writes("b.txt", "δύο\n"), says(text("Έτοιμο."))]);
    const having = await inCopy(...check);
    expect(having.exit, having.err).toBe(0);
  });

  it("keeps what the commit has, and goes on without what is gone", async () => {
    put("cache/known.txt", "of the commit\n");
    shop.git("add", "--force", "cache/known.txt");
    commit("one file of a folder that git leaves out");
    put("cache/known.txt", "changed since\n");
    put("cache/new.txt", "new\n");
    put("node_modules/dep/index.js", "1\n");
    expect((await copies("cache/new.txt", "node_modules")).exit).toBe(0);
    writeFileSync(config(), JSON.stringify({ [realpathSync(shop.root)]: ["cache", "target"] }));
    // A copy in which nothing was changed goes at the end of its task.
    await shop.modelSays([writes("mine.txt", "1\n"), says(text("Έτοιμο."))]);
    const ran = await inCopy();
    expect(ran.exit, ran.err).toBe(0);
    expect(flat(ran)).toContain("the copy does not have target: it is not there");
    expect(readFileSync(join(ran.folder, "cache/known.txt"), "utf8")).toBe("of the commit\n");
  });

  it("does not begin when the file of names is wrong, and leaves nothing behind", async () => {
    mkdirSync(dirname(config()), { recursive: true });
    for (const wrong of ["[]", '{"/x":"node_modules"}', '{"/x":["../out"]}', "{", '{"/x":[1]}']) {
      writeFileSync(config(), wrong);
      const ran = await inCopy();
      expect([wrong, ran.exit, ran.err]).toEqual([
        wrong,
        2,
        expect.stringMatching(/copies\.json|inside of/u),
      ]);
    }
    expect(worktrees()).toBe(1);
    expect(shop.git("branch", "--list", `${BRAND.command}/*`)).toBe("");
  });
});

describe("the command that gets a copy ready", () => {
  const isReadyWith = (command: string, ...allowed: string[]) => {
    const file = { [realpathSync(shop.root)]: command };
    writeFileSync(join(shop.at.home, "config", "worktrees.json"), JSON.stringify(file), {
      mode: 0o600,
    });
    const rules = new OwnerRules(shop.at.home);
    for (const program of allowed) rules.command("allow", [program]);
  };

  it("finds there what was brought, and what it makes is there too", async () => {
    put("node_modules/dep/index.js", "1\n");
    expect((await copies("node_modules")).exit).toBe(0);
    isReadyWith("cp node_modules/dep/index.js node_modules/dep/ready.js", "cp");
    await shop.modelSays([says(text("Έτοιμο."))]);
    const ran = await inCopy("--check", "test -f node_modules/dep/ready.js");
    expect(ran.exit, ran.err).toBe(0);
    expect(existsSync(shop.inProject("node_modules/dep/ready.js"))).toBe(false);
  });

  it("is the way that the person has chosen, so no other one is proposed", async () => {
    put("node_modules/dep/index.js", "1\n");
    isReadyWith("mkdir node_modules", "mkdir");
    // A copy in which nothing was changed goes at the end of its task.
    await shop.modelSays([writes("mine.txt", "1\n"), says(text("Έτοιμο."))]);
    const ran = await inCopy();
    expect(ran.exit, ran.err).toBe(0);
    expect(existsSync(join(ran.folder, "node_modules"))).toBe(true);
    expect(flat(ran)).not.toContain("the copy has no node_modules");
  });

  it("leaves no copy when its file is wrong, and nothing was copied for it", async () => {
    isReadyWith("");
    const ran = await inCopy();
    expect([ran.exit, ran.err.includes("worktrees.json")]).toEqual([2, true]);
    expect(worktrees()).toBe(1);
  });

  it("works once for a task in parts, and each part has what it has made", async () => {
    const makes = "mkdir -p cache one/cache && cp a.txt cache/made.txt && cp a.txt one/cache/x";
    isReadyWith(makes, "mkdir", "cp");
    await switchOn(shop, "parallel");
    const { player } = await shop.modelSays([
      partOf("part-1", bash("cat cache/made.txt > one/x.txt", "l1")),
      partOf(
        "part-2",
        bash("mkdir -p two/node_modules; echo 2 > two/node_modules/a; echo 2 > two/x.txt", "l2"),
      ),
      partOf("part-1", says(text("Έτοιμο το ένα."))),
      partOf("part-2", says(text("Έτοιμο το δύο."))),
    ]);
    put("one/y.txt", "1\n");
    shop.git("add", "one");
    commit("a place for the first part");
    const parts = ["--part", "one: ένα", "--part", "two: δύο"];
    const check = ["--check", "grep -q ένα one/x.txt && test -f cache/made.txt"];
    const ran = await shop.cli(["run", "Δύο", "-m", "accept-edits", ...parts, ...check]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(player.requests.map(({ matched }) => matched)).toEqual([true, true, true, true]);
    expect(flat(ran).split("the copy gets ready")).toHaveLength(2);
    // What the command has made is nobody's work. What a part has made itself is, and the person hears that no commit has it.
    expect(flat(ran).match(/[\w-]+: git ignores \S+/g)).toEqual([
      "part-2: git ignores two/node_modules/,",
    ]);
  });
});

describe("making the copy", () => {
  const made = async (signal?: AbortSignal) => {
    const project = await projectAt(shop.root, process.env);
    const at = {
      appHome: shop.at.home,
      env: process.env,
      ...(signal === undefined ? {} : { signal }),
    };
    return fullCopy(at, project, "0123abcd");
  };

  it("ends with the person who does not wait for it, and leaves nothing behind", async () => {
    put("node_modules/dep/index.js", "1\n");
    expect((await copies("node_modules")).exit).toBe(0);
    await expect(made(AbortSignal.abort())).rejects.toThrow("nothing was begun");
    expect(worktrees()).toBe(1);
    expect(shop.git("branch", "--list", `${BRAND.command}/*`)).toBe("");
    expect(existsSync(`${shop.root}-${BRAND.command}`)).toBe(false);
  });

  it("leaves out the socket of a program that works, and brings everything beside it", async () => {
    put("node_modules/dep/index.js", "1\n");
    // The name of a socket may only be short, so it is made from inside of the folder.
    const script = `process.chdir(${JSON.stringify(shop.inProject("node_modules"))}); require("node:net").createServer().listen("s", () => console.log("on"))`;
    const program = spawn(process.execPath, ["-e", script], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      await once(program.stdout, "data");
      expect((await copies("node_modules")).exit).toBe(0);
      const { copy, notes } = await made();
      expect(notes).toEqual([]);
      expect(readdirSync(join(copy.folder, "node_modules"))).toEqual(["dep"]);
    } finally {
      program.kill();
      await once(program, "exit");
    }
  });

  it("knows at most fifty names for a project", async () => {
    const names = Array.from({ length: 51 }, (_, at) => `cache/${at}`);
    for (const name of names) put(name, "1\n");
    const said = await copies(...names);
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining("at most 50")]);
    expect((await copies(...names.slice(1))).exit).toBe(0);
  });
});

describe("the other copies", () => {
  it("a fork with files has it too", async () => {
    put("node_modules/dep/index.js", "1\n");
    expect((await copies("node_modules")).exit).toBe(0);
    await shop.modelSays([writes("b.txt", "δύο\n"), says(text("Έτοιμο."))]);
    expect((await shop.cli(["run", "Γράψε", "-m", "accept-edits"])).exit).toBe(0);
    const made = await shop.cli(["fork", "last", "--files", "--json"]);
    expect(made.exit, made.err).toBe(0);
    const { copy } = made.json() as { copy: { folder: string } };
    expect(readdirSync(copy.folder)).toEqual(expect.arrayContaining(["b.txt", "node_modules"]));
  });

  // A played model knows an agent by the branch in its last message, and that stands there again after each change that git sees.
  it("each part of a task has it, and nobody calls it work that was not taken", async () => {
    put("one/node_modules/dep/index.js", "1\n");
    put("one/cache/settings.txt", "2\n");
    expect((await copies("node_modules", "one/cache/settings.txt")).exit).toBe(0);
    await switchOn(shop, "parallel");
    const both = "cat one/node_modules/dep/index.js one/cache/settings.txt > one/both.txt";
    const { player } = await shop.modelSays([
      partOf("part-1", bash(both, "l1")),
      partOf("part-2", writes("two/x.txt", "δύο\n")),
      partOf("part-1", says(text("Έτοιμο το ένα."))),
      partOf("part-2", says(text("Έτοιμο το δύο."))),
    ]);
    const parts = ["--part", "one: ένα", "--part", "two: δύο"];
    const check = ["--check", "test -f one/node_modules/dep/index.js && grep -q 2 one/both.txt"];
    const ran = await shop.cli(["run", "Δύο", "-m", "accept-edits", ...parts, ...check]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(player.requests.map(({ matched }) => matched)).toEqual([true, true, true, true]);
    expect(flat(ran)).not.toContain("git ignores");
    // The copies of the parts are gone, and that of the whole is there with everything.
    expect(worktrees()).toBe(2);
  });

  it("what a part makes in such a place is said, and what it changes there is not lost", async () => {
    put("one/cache/settings.txt", "1\n");
    put("two/.tool", "1\n");
    writeFileSync(join(shop.root, ".git", "info", "exclude"), ".tool\n");
    expect((await copies("one/cache/settings.txt", "two/.tool")).exit).toBe(0);
    await switchOn(shop, "parallel");
    const { player } = await shop.modelSays([
      partOf("part-1", bash("echo 1 > one/cache/more.txt; echo 1 > one/x.txt", "l1")),
      partOf("part-2", bash("echo 2 > two/.tool; echo 2 > two/x.txt", "l2")),
      partOf("part-1", says(text("Έτοιμο το ένα."))),
      partOf("part-2", says(text("Έτοιμο το δύο."))),
    ]);
    const parts = ["--part", "one: ένα", "--part", "two: δύο"];
    const ran = await shop.cli(["run", "Δύο", "-m", "accept-edits", ...parts]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(player.requests.map(({ matched }) => matched)).toEqual([true, true, true, true]);
    expect(flat(ran)).toContain("part-1: git ignores one/cache/, so nothing of it was taken");
    expect(flat(ran)).toMatch(
      /part-2: git ignores two\/\.tool, so it is in no commit\. It is still in/u,
    );
    expect(readFileSync(shop.inProject("two/.tool"), "utf8")).toBe("1\n");
    // The project, the copy of the whole, and the one with the changed file.
    expect(worktrees()).toBe(3);
  });
});
