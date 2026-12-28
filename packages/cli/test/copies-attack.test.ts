/**
 * What a copy of a project gets, when somebody wants more from it than the owner has said (f-more-2 §2): links in the way, keys inside of a named
 * folder, another repository, and what names the project itself. Git and the files are the real ones.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bringInto, fullCopy, madeIn } from "../src/work/bring.ts";
import { readCopies, setCopies } from "../src/work/copy-names.ts";
import { projectAt } from "../src/work/project.ts";

vi.setConfig({ testTimeout: 60_000 });

let base: string;
let root: string;
let home: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "copies-")));
  [root, home] = [join(base, "project"), join(base, "home")];
  mkdirSync(root);
  mkdirSync(join(home, "config"), { recursive: true });
  git("init", "--quiet", "-b", "main");
  put(".gitignore", "node_modules\n.venv\ncache/\n");
  put("a.txt", "eins\n");
  commit();
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const git = (...words: string[]) =>
  execFileSync("git", ["-C", root, ...words], { encoding: "utf8" });
const commit = () => {
  git("add", "--all");
  git("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", "one");
};
const putAt = (place: string, content: string) => {
  mkdirSync(dirname(place), { recursive: true });
  writeFileSync(place, content);
};
const put = (path: string, content: string) => putAt(join(root, path), content);
const made = async (signal?: AbortSignal) => {
  const given = { appHome: home, env: process.env };
  const at = signal === undefined ? given : { ...given, signal };
  const { copy, notes } = await fullCopy(at, await projectAt(root, process.env), "0123abcd");
  return { notes, folder: copy.folder, at: (path: string) => join(copy.folder, path) };
};
const copiesNow = () => git("worktree", "list", "--porcelain").match(/^worktree /gmu)?.length;

describe("a link in the way", () => {
  it("leads nothing out of the copy, whether the commit has it above the place or at it", async () => {
    const outside = join(base, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(root, "packages"));
    commit();
    // The person has a real folder there since, which is in no commit.
    rmSync(join(root, "packages"));
    put("packages/one/node_modules/dep/index.js", "1\n");
    put("node_modules/dep/index.js", "2\n");
    await setCopies(home, root, ["node_modules"], process.env);
    const { notes, at } = await made();
    expect(readdirSync(outside)).toEqual([]);
    expect(notes).toEqual([expect.stringContaining("is beyond a symbolic link")]);
    expect(readFileSync(at("node_modules/dep/index.js"), "utf8")).toBe("2\n");
  });

  it("stays as it is in the copy, and nothing is written through it", async () => {
    const [outside, copy] = [join(base, "outside"), join(base, "copy")];
    putAt(join(outside, "kept.txt"), "kept\n");
    mkdirSync(join(copy, "cache"), { recursive: true });
    symlinkSync(join(outside, "kept.txt"), join(copy, "cache/file"));
    symlinkSync(join(outside, "new.txt"), join(copy, "cache/dangling"));
    symlinkSync(outside, join(copy, "cache/folder"));
    symlinkSync(outside, join(copy, "node_modules"));
    put("cache/file", "other\n");
    put("cache/dangling", "other\n");
    put("node_modules/dep/index.js", "1\n");
    expect(await bringInto(root, copy, ["cache"])).toEqual([]);
    put("cache/folder/in.txt", "other\n");
    expect(await bringInto(root, copy, ["cache"])).toHaveLength(1);
    expect(await bringInto(root, copy, ["node_modules"])).toHaveLength(1);
    put("node_modules/one/cache/x", "1\n");
    expect(await bringInto(root, copy, ["node_modules/one/cache"])).toEqual([
      "the copy does not have all of node_modules/one/cache: node_modules is no folder there",
    ]);
    expect(readdirSync(outside)).toEqual(["kept.txt"]);
    expect(readFileSync(join(outside, "kept.txt"), "utf8")).toBe("kept\n");
  });
});

describe("what never goes into a copy", () => {
  it("is a file with the name of keys, also inside of a folder that is named, but the files of a package are its own", async () => {
    put("cache/one/.env", "KEY=1\n");
    put("cache/one/server.pem", "x\n");
    put("cache/one/data.txt", "1\n");
    put(".venv/lib/python3.12/site-packages/certs/cacert.pem", "x\n");
    put("node_modules/theme/tokens.json", "{}\n");
    await setCopies(home, root, ["cache", ".venv", "node_modules"], process.env);
    const { notes, at } = await made();
    expect(readdirSync(at("cache/one"))).toEqual(["data.txt"]);
    expect(notes).toEqual([
      "the copy does not have 2 files of cache with the names of keys: cache/one/.env, cache/one/server.pem",
    ]);
    expect(existsSync(at(".venv/lib/python3.12/site-packages/certs/cacert.pem"))).toBe(true);
    expect(existsSync(at("node_modules/theme/tokens.json"))).toBe(true);
  });

  it("is what git keeps of another repository, because it can lead to the one beside it", async () => {
    git("worktree", "add", "--quiet", "--detach", join(root, "cache/other"));
    put("node_modules/dep/.git/config", "[core]\n");
    put("node_modules/dep/index.js", "1\n");
    await setCopies(home, root, ["cache", "node_modules"], process.env);
    const { notes, at } = await made();
    expect(notes).toEqual([]);
    expect(readdirSync(at("cache/other"))).toEqual([".gitignore", "a.txt"]);
    expect(readdirSync(at("node_modules/dep"))).toEqual(["index.js"]);
  });

  it("is a folder that the commit of the copy does not leave out, because all of it would be work there", async () => {
    put(".gitignore", "node_modules\n.venv\ncache/\nbuild/\n");
    put("build/x.js", "1\n");
    put("cache/x", "1\n");
    put('strange "one"\n/cache/x', "1\n");
    await setCopies(home, root, ["build", "cache"], process.env);
    const { notes, folder, at } = await made();
    expect(existsSync(at("cache/x"))).toBe(true);
    expect(existsSync(at('strange "one"\n/cache/x'))).toBe(true);
    expect(existsSync(at("build"))).toBe(false);
    expect(notes).toEqual([
      "the copy does not have build: git does not leave it out there. Is the .gitignore that leaves it out in a commit?",
    ]);
    expect(execFileSync("git", ["-C", folder, "status", "--porcelain"], { encoding: "utf8" })).toBe(
      "",
    );
  });
});

describe("what names the project itself", () => {
  it("names the copy there: a link with a whole path, and the files of a virtual environment", async () => {
    put("packages/one/index.js", "1\n");
    commit();
    put("node_modules/.keep", "");
    symlinkSync(join(root, "packages/one"), join(root, "node_modules/one"));
    symlinkSync(join(base, "project-two"), join(root, "node_modules/two"));
    symlinkSync("../packages/one", join(root, "node_modules/three"));
    const inPackages = ".venv/lib/python3.12/site-packages";
    put(".venv/pyvenv.cfg", `home = /usr/bin\ncommand = python -m venv ${root}/.venv\n`);
    put(".venv/bin/pytest", `#!${root}/.venv/bin/python\nimport sys\n`);
    chmodSync(join(root, ".venv/bin/pytest"), 0o755);
    put(".venv/bin/activate", `VIRTUAL_ENV='${root}/.venv'\nexport VIRTUAL_ENV\n`);
    put(`${inPackages}/__editable__.one.pth`, `${root}/src\n${root}-two/src\n${root}\n`);
    put(`${inPackages}/__editable___one_finder.py`, `MAPPING = {'one': '${root}/src/one'}\n`);
    put(`${inPackages}/one/words.py`, `WHERE = "${root}/src"\n`);
    put("node_modules/four/bin/run", `#!${root}/tool\n`);
    await setCopies(home, root, ["node_modules", ".venv"], process.env);
    const { notes, folder, at } = await made();
    expect(notes).toEqual([]);
    expect(readlinkSync(at("node_modules/one"))).toBe(join(folder, "packages/one"));
    expect(readlinkSync(at("node_modules/two"))).toBe(join(base, "project-two"));
    expect(readlinkSync(at("node_modules/three"))).toBe("../packages/one");
    const read = (path: string) => readFileSync(at(path), "utf8");
    expect(read(".venv/bin/pytest")).toBe(`#!${folder}/.venv/bin/python\nimport sys\n`);
    expect(() => execFileSync("test", ["-x", at(".venv/bin/pytest")])).not.toThrow();
    expect(read(".venv/bin/activate")).toContain(`VIRTUAL_ENV='${folder}/.venv'`);
    expect(read(`${inPackages}/__editable__.one.pth`)).toBe(
      `${folder}/src\n${root}-two/src\n${folder}\n`,
    );
    expect(read(`${inPackages}/__editable___one_finder.py`)).toContain(`'${folder}/src/one'`);
    // The words of a package are its own.
    expect(read("node_modules/four/bin/run")).toBe(`#!${root}/tool\n`);
    expect(read(`${inPackages}/one/words.py`)).toBe(`WHERE = "${root}/src"\n`);
    expect(readFileSync(join(root, ".venv/bin/pytest"), "utf8")).toContain(`#!${root}/.venv`);
  });
});

it("a file that the commit has keeps its words, also when they name the project", async () => {
  const copy = join(base, "copy");
  put(".venv/pyvenv.cfg", `home = ${root}/python\n`);
  putAt(join(copy, ".venv/pyvenv.cfg"), `home = ${root}/other\n`);
  expect(await bringInto(root, copy, [".venv"])).toEqual([]);
  expect(readFileSync(join(copy, ".venv/pyvenv.cfg"), "utf8")).toBe(`home = ${root}/other\n`);
});

describe("the file of the names", () => {
  it("knows a project by a path with a link, a home or a slash at its end, and takes such a name away", async () => {
    put("cache/x", "1\n");
    symlinkSync(root, join(base, "link"));
    const file = join(home, "config", "copies.json");
    for (const name of [join(base, "link"), `${root}/`, `~/${root.slice(base.length + 1)}`]) {
      writeFileSync(file, JSON.stringify({ [name]: ["./cache/"], "/another": ["target"] }));
      const env = { ...process.env, HOME: base };
      expect([name, (await readCopies(home, root, env)).names]).toEqual([name, ["cache"]]);
    }
    writeFileSync(file, JSON.stringify({ [join(base, "link")]: ["cache"], "/another": ["x"] }));
    await setCopies(home, root, [], process.env);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "/another": ["x"] });
  });
});

describe("work in a place that was brought", () => {
  it("is what no file is any more: a link or a folder is looked at, and not read", async () => {
    const copy = join(base, "copy");
    for (const name of ["one", "two", "three", "four"]) {
      put(`cache/${name}`, "1\n");
      if (name !== "one" && name !== "two") putAt(join(copy, `cache/${name}`), "1\n");
    }
    writeFileSync(join(copy, "cache/four"), "2\n");
    // As long as the file was.
    symlinkSync("/x", join(copy, "cache/one"));
    mkdirSync(join(copy, "cache/two"));
    const names = ["one", "two", "three", "four"].map((name) => `cache/${name}`);
    expect(await madeIn(root, copy, names, names)).toEqual([
      "cache/one",
      "cache/two",
      "cache/four",
    ]);
  });
});

it("a file that cannot be read takes nothing from the others, and a folder that nobody may change can go again", async () => {
  for (const name of ["a", "b", "c", "d", "e"]) put(`cache/${name}`, "1\n");
  put("cache/closed/x", "1\n");
  for (const name of ["a", "b", "c", "d"]) chmodSync(join(root, "cache", name), 0o000);
  chmodSync(join(root, "cache/closed"), 0o500);
  await setCopies(home, root, ["cache"], process.env);
  const { notes, folder, at } = await made();
  expect(readdirSync(at("cache")).sort()).toEqual(["closed", "e"]);
  expect(existsSync(at("cache/closed/x"))).toBe(true);
  expect(notes).toEqual([
    expect.stringMatching(
      /^the copy does not have all of cache: cache\/a: .+, cache\/b: .+ and 1 more$/u,
    ),
  ]);
  git("worktree", "remove", "--force", folder);
  expect(existsSync(folder)).toBe(false);
  chmodSync(join(root, "cache/closed"), 0o700);
});

it("a person who stops in the middle of a large folder has no copy left behind", async () => {
  for (let at = 0; at < 3_000; at += 1) put(`node_modules/p${at % 100}/f${at}.js`, "1\n");
  await setCopies(home, root, ["node_modules"], process.env);
  const stop = new AbortController();
  const folder = `${root}-${BRAND.command}/0123abcd`;
  const making = made(stop.signal);
  const early = making.catch((error: unknown) => error);
  await vi.waitFor(() => expect(existsSync(join(folder, "node_modules"))).toBe(true), 30_000);
  stop.abort();
  expect(String(await early)).toContain("nothing was begun");
  expect(copiesNow()).toBe(1);
  expect(existsSync(dirname(folder))).toBe(false);
  expect(git("branch", "--list", `${BRAND.command}/*`)).toBe("");
});
