/** What git says about the changes of a person, in repositories that have odd settings, names and programs of their own. Git is the real one. */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitIn } from "@harness/context";
import { shownIn } from "@harness/orchestrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mentionsIn } from "../src/work/attach.ts";
import { ownChanges, type Since, sinceIn, wordOf } from "../src/work/own-changes.ts";

let top = "";
let root = "";
const gitAt = (folder: string, ...words: string[]) => {
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.org"];
  const all = ["-C", folder, ...who, "-c", "protocol.file.allow=always", ...words];
  return execFileSync("git", all, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
};
const git = (...words: string[]) => gitAt(root, ...words);
const put = (name: string, text: string | Buffer, folder = root) => {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), text);
};
const commit = (folder = root) => {
  gitAt(folder, "add", "--all");
  gitAt(folder, "commit", "--quiet", "--message", "x");
};
const born = (folder: string) => {
  mkdirSync(folder);
  gitAt(folder, "init", "--quiet", "--initial-branch", "main");
  put("a.txt", "one\n", folder);
  commit(folder);
};
beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "own-changes-")));
  root = join(top, "project");
  born(root);
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

const ALL: Since = { kind: "diff", base: null, paths: [] };
const lookAt = async (since: Since = ALL, folder = root) => {
  const found = await ownChanges(gitIn(folder), since);
  const patch = await found.patch(found.known);
  return { ...found, text: patch, lines: Object.fromEntries(shownIn(patch, found.known)) };
};

describe("the changes of a person", () => {
  it.each([
    ["diff.mnemonicPrefix", "true"],
    ["diff.noprefix", "true"],
    ["diff.srcPrefix", "old/"],
    ["diff.context", "0"],
  ])("have the same places when git is set up with %s", async (name, value) => {
    const lines = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`);
    put("a/x.ts", `${lines.join("\n")}\n`);
    commit();
    git("config", name, value);
    put("a/x.ts", `${lines.with(9, "changed").join("\n")}\n`);
    expect((await lookAt()).lines).toEqual({ "a/x.ts": [[7, 13]] });
  });

  it("have their places also in files with names that git writes in quotes", async () => {
    const names = ['q"uote.ts', "back\\slash.ts", "tab\tname.ts", "new\nline.ts", "bell\u0007.ts"];
    for (const name of [...names, "με κενό.ts"]) put(name, "1\n");
    commit();
    for (const name of [...names, "με κενό.ts"]) put(name, "2\n");
    const { known, lines } = await lookAt();
    expect([...known].sort()).toEqual([...names, "με κενό.ts"].sort());
    expect(Object.keys(lines).sort()).toEqual([...names, "με κενό.ts"].sort());
  });

  it("start no program that a submodule names, and look at no more of it than its commit", async () => {
    const other = join(top, "other");
    born(other);
    git("submodule", "--quiet", "add", other, "sub");
    commit();
    const sub = join(root, "sub");
    const mark = join(top, "began");
    gitAt(sub, "config", "filter.own.clean", `touch '${mark}'; cat`);
    gitAt(sub, "config", "diff.external", `touch '${mark}' #`);
    gitAt(sub, "config", "core.fsmonitor", `touch '${mark}' #`);
    put(".gitattributes", "*.txt filter=own\n", sub);
    put("a.txt", "two\n", sub);
    expect((await lookAt()).known).toEqual([]);
    git("config", "diff.submodule", "diff");
    expect((await lookAt()).known).toEqual([]);
    gitAt(sub, "-c", "filter.own.clean=cat", "commit", "--quiet", "--all", "--message", "y");
    rmSync(mark, { force: true });
    const { known, text } = await lookAt();
    expect(known).toEqual(["sub"]);
    expect(text).toMatch(/\+Subproject commit [0-9a-f]{40}/);
    expect(existsSync(mark)).toBe(false);
  });

  it("fetch nothing that is not here, and start no program for it", async () => {
    const [folder = "", name = ""] = [
      git("rev-parse", "HEAD:a.txt").slice(0, 2),
      git("rev-parse", "HEAD:a.txt").trim().slice(2),
    ];
    const mark = join(top, "began");
    rmSync(join(root, ".git/objects", folder, name));
    for (const [key, value] of [
      ["core.repositoryFormatVersion", "1"],
      ["extensions.partialClone", "origin"],
      ["remote.origin.url", "ssh://nowhere.invalid/x"],
      ["remote.origin.promisor", "true"],
      ["core.sshCommand", `touch '${mark}'; false`],
    ] as const)
      git("config", key, value);
    put("a.txt", "two\n");
    await expect(lookAt()).rejects.toThrow();
    expect(existsSync(mark)).toBe(false);
  });

  it("name the files of which git shows no text, also when the project itself has said so", async () => {
    put("picture.bin", Buffer.from([0, 1, 2]));
    put("hidden.ts", "good\n");
    commit();
    put(".gitattributes", "hidden.ts binary\n");
    put("picture.bin", Buffer.from([0, 1, 3]));
    put("hidden.ts", "bad\n");
    chmodSync(join(root, "a.txt"), 0o755);
    const { known, blind, fresh } = await lookAt();
    expect(known).toEqual(["a.txt", "hidden.ts", "picture.bin"]);
    expect(blind).toEqual(["hidden.ts", "picture.bin"]);
    expect(fresh).toEqual([".gitattributes"]);
  });

  it("are those of the project, when it is one folder of a repository", async () => {
    put("inside/x.ts", "1\n");
    put("outside/y.ts", "1\n");
    commit();
    put("inside/x.ts", "2\n");
    put("outside/y.ts", "2\n");
    put("outside/new.ts", "3\n");
    const inside = join(root, "inside");
    for (const [paths, names] of [
      [[], ["x.ts"]],
      [["../**"], ["x.ts"]],
      [[join(root, "outside/**")], []],
    ]) {
      const { known, fresh } = await lookAt({ ...ALL, paths: paths ?? [] }, inside);
      expect([paths, known, fresh]).toEqual([paths, names, []]);
    }
  });

  it("leave the repository as it was", async () => {
    put("a.txt", "two\n");
    const before = readdirSync(join(root, ".git"), { recursive: true }).sort();
    await lookAt();
    expect(readdirSync(join(root, ".git"), { recursive: true }).sort()).toEqual(before);
  });
});

describe("the word for changes", () => {
  it.each([
    "main",
    "HEAD~3",
    "HEAD^2",
    "v1.2",
    "feature/παράδειγμα",
    "1234567",
    "2026-12",
    "HEAD@{1}",
    "@{upstream}",
    "@",
    "fix(parser)",
    "a,b",
    "v1.",
    "what!",
  ])("names the same changes when somebody reads it: since %s", (base) => {
    for (const paths of [[], ["src/**", "*.md"], ["σ[a-z]?.ts"]]) {
      const since = { kind: "diff", base, paths } as const;
      const said = mentionsIn(`Check this: ${wordOf(since)}`);
      expect(said).toEqual([{ name: expect.any(String), lines: null }]);
      expect(sinceIn(said[0]?.name ?? "")).toEqual(since);
    }
  });
});
