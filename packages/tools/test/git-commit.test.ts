/** Which command is a commit that the harness makes itself, and which one is not. Nothing is run here. */
import { describe, expect, it } from "vitest";
import { plainCommit } from "../src/core/git-commit.ts";

const plan = (command: string) => {
  const found = plainCommit(command);
  return found !== null && "plan" in found ? found.plan : found;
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
      "git status\ngit commit -m x",
    ])
      expect([mixed, why(mixed)]).toEqual([mixed, expect.stringContaining("command of their own")]);
    expect(why("git add a")).toContain("same command");
    expect(why("git commit")).toContain("-m");
    expect(why("git commit --amend -m x")).toContain("--amend");
    expect(why("git commit --no-verify -m x")).toContain("--no-verify");
    expect(why("git add -p a && git commit -m x")).toContain("-p");
    expect(why("git commit -m ''")).toContain("empty");
  });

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
});
