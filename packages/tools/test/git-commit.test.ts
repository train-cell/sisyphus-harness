/** Which command is a commit that the harness makes itself, and which one is not. Nothing is run here. */
import { describe, expect, it } from "vitest";
import { askedCommit, plainCommit } from "../src/core/git-commit.ts";
import { firstUnread, mixedTexts, ODD } from "./support/read-through.ts";

const plan = (command: string) => {
  const found = plainCommit(command);
  if (found === null || !("plan" in found)) return found;
  const { place, left, ...plan } = found.plan;
  return { ...plan, ...(place === null ? {} : { place }), ...(left.length === 0 ? {} : { left }) };
};

describe("a command that commits", () => {
  it("is read as the files and the words, in the forms that models write", () => {
    expect(plan(`git add dates.py 'a b.txt' && git commit -m "Fix the \\"dates\\""`)).toEqual({
      adds: [["dates.py", "a b.txt"]],
      message: 'Fix the "dates"',
    });
    expect(plan("git add -A; git commit -qm 'α' -m 'β' 2>&1")).toEqual({
      adds: ["all"],
      message: "α\n\nβ",
    });
    expect(plan("git add . && git add -u && git commit --message=x")).toEqual({
      adds: [["."], "tracked"],
      message: "x",
    });
    expect(plan("git commit -am x")).toEqual({ adds: ["tracked"], message: "x" });
    expect(plan("git commit --all --message 'x y'")).toEqual({ adds: ["tracked"], message: "x y" });
    expect(plan("git add -- -odd.txt\ngit commit -m x")).toEqual({
      adds: [["-odd.txt"]],
      message: "x",
    });
    const heredoc = `git add a && git commit -m "$(cat <<'EOF'\nTitle: \`a\` & $b\n\n- one "thing"\nEOF\n)"`;
    expect(plan(heredoc)).toEqual({ adds: [["a"]], message: 'Title: `a` & $b\n\n- one "thing"' });
  });

  it("leaves out what only looks, and names it", () => {
    expect(
      plan("git add a && git commit -m x && git status --short && git --no-pager log --oneline -1"),
    ).toEqual({
      adds: [["a"]],
      message: "x",
      left: ["git status --short", "git --no-pager log --oneline -1"],
    });
    expect(plan("git diff --stat; git commit -am 'x'; git show --stat HEAD")).toEqual({
      ...{ adds: ["tracked"], message: "x" },
      left: ["git diff --stat", "git show --stat HEAD"],
    });
  });

  it("keeps each word of the message, also one that is an option elsewhere", () => {
    expect(plan('git add a && git --no-pager commit -m "--no-pager"')).toEqual({
      ...{ adds: [["a"]], message: "--no-pager" },
    });
  });

  it("can begin with the way into a folder, and whoever makes it looks whose folder that is", () => {
    expect(plan("cd '/work/my project' && git add a && git commit -m x")).toEqual({
      ...{ adds: [["a"]], message: "x" },
      place: "/work/my project",
    });
    expect(plainCommit("cd lib; npm test && git add a && git commit -m x")).toEqual({
      place: "lib",
      why: expect.stringContaining("command of their own"),
    });
    expect(plainCommit("cd lib && git add $(ls) && git commit -m x")).toMatchObject({
      place: "lib",
    });
    for (const other of [
      "cd && git commit -m x",
      "cd ~ && git commit -m x",
      "cd $HOME/x && git commit -m x",
      "cd a b && git commit -m x",
      "cd - && git commit -m x",
      "cd a && cd b && git commit -m x",
      "git add a && cd b && git commit -m x",
      "pushd a && git commit -m x",
    ])
      expect([other, plainCommit(other)]).toEqual([other, null]);
  });

  it("with something else in it is told how it is done, and nobody is asked", () => {
    const why = (command: string) => {
      const found = plainCommit(command);
      return found !== null && "why" in found ? found.why : found;
    };
    for (const mixed of [
      "npm test && git add a && git commit -m x",
      "git add a && git commit -m x && git push",
      "git commit -m x; echo done",
      "git add $(ls) && git commit -m x",
      "git add *.py && git commit -m x",
      "git add a | cat; git commit -m x",
      'git commit -m "$TITLE"',
      "git status > out.txt\ngit commit -m x",
      "git log --output=out.txt && git commit -m x",
      "git branch new && git commit -m x",
      // Git takes the beginning of an option for the whole, and two files that differ are a no as well.
      "git diff --quie && git commit -m x",
      "git log --outp=out.txt && git commit -m x",
      "git diff --no-index a b && git commit -m x",
    ])
      expect([mixed, why(mixed)]).toEqual([mixed, expect.stringContaining("command of their own")]);
    expect(why("git add a")).toContain("same command");
    expect(why("git commit")).toContain("-m");
    expect(why("git commit --amend -m x")).toContain("--amend");
    expect(why("git commit --no-verify -m x")).toContain("--no-verify");
    expect(why("git add -p a && git commit -m x")).toContain("-p");
    expect(why("git commit -m ''")).toContain("empty");
  });

  it("is read to its end, also with a backslash before its long words, and is then no plain one", () => {
    const command = `git commit -m \\"$(cat <<'E'\nx\nE\n)"`;
    expect(firstUnread("core/git-commit.ts", "read.plainCommit", [command])).toBeNull();
    expect(plan(command)).toMatchObject({ why: expect.stringContaining("git add FILE") });
  }, 60_000);

  it("is no plain one when its long words stand between single quotes, and no sign of the reader gets into the message", () => {
    for (const command of [
      `git add a && git commit -m 'see "$(cat <<"E"\nx\nE\n)"'`,
      `git add a && git commit -m 'see "$(cat <<'E'\nx\nE\n)"'`,
      `git add 'a"$(cat <<"E"\nx\nE\n)"' && git commit -m x`,
    ])
      expect([command, plan(command)]).toMatchObject([
        command,
        { why: expect.stringContaining("git add FILE") },
      ]);
    // The same words without the quotes around them are read as before.
    expect(plan(`git add a && git commit -m "$(cat <<"E"\nx 'y'\nE\n)"`)).toMatchObject({
      message: "x 'y'",
    });
  });

  it("is read to its end whatever stands in it", () => {
    const texts = mixedTexts(4_000, ODD).map((text) => `git commit -m ${text}`);
    expect(firstUnread("core/git-commit.ts", "read.plainCommit", texts)).toBeNull();
  }, 60_000);

  it("is none where git is only spoken about, or works in another place", () => {
    for (const other of [
      "git log --grep commit",
      'echo "git commit -m x"',
      "rg 'git add' docs",
      "git status --short",
      "cd /tmp/x && git init && git add . && git commit -m x",
      "git -C ../other commit -m x",
      "GIT_DIR=x git commit -m x",
      "git -c user.name=x commit -m x",
      "git clone a b && git add c",
      "./commit.sh",
    ])
      expect([other, plainCommit(other)]).toEqual([other, null]);
  });

  it("is asked about with every name, and beyond sixty with their number and their folders, as one word that a shell reads", () => {
    const look = {
      plan: { adds: [], message: "It's one", place: null, left: [] },
      ...{ folder: ".", branch: "main", head: null, mark: "move 1", notStarted: [] },
      ...{ tree: "1a2b3c4d5e6f7a8b", added: 62, removed: 0, reads: [] },
    };
    const files = Array.from({ length: 62 }, (_none, at) => ({ how: "A", path: `f${at}.txt` }));
    const few = askedCommit({ ...look, files: files.slice(0, 60) });
    expect(few).toMatch(/^git commit -m 'It'\\''s one' # on main, the first commit, move 1, /u);
    expect(few).toMatch(/tree 1a2b3c4d5e6f: A f0\.txt, .*A f59\.txt$/u);
    expect(askedCommit({ ...look, files })).toMatch(/A f59\.txt, and 2 more \(2 in \.\/\)$/u);
    const far = ["src/a/b.ts", "zz/evil.sh", "src/c.ts"].map((path) => ({ how: "A", path }));
    expect(askedCommit({ ...look, files: [...files, ...far] })).toMatch(
      /and 5 more \(2 in \.\/, 2 in src\/, 1 in zz\/\)$/u,
    );
    const wide = Array.from({ length: 100 }, (_none, at) => ({ how: "A", path: `d${at}/f` }));
    expect(askedCommit({ ...look, files: wide })).toMatch(
      /1 in d79\/, and 20 in other folders\)$/u,
    );
  });
});
