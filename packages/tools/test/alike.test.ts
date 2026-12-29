/** Which calls of one answer are asked about together (plan §6.2, point 4, D291): never two that a rule could tell apart, and in doubt none. */
import { describe, expect, it } from "vitest";
import { actKey } from "../src/run/alike.ts";
import type { ActionRequest } from "../src/tool.ts";

const command = (shell: string, more: Partial<ActionRequest> = {}): ActionRequest => ({
  ...{ permission: "process_exec", tool_class: "shell", command: { shell } },
  ...more,
});
const files = (permission: "fs_read" | "fs_write", ...paths: string[]): ActionRequest => ({
  ...{ permission, tool_class: "write", paths },
});
const areAlike = (one: ActionRequest, other: ActionRequest) => {
  const key = actKey(one);
  return key !== null && key === actKey(other);
};
/** Out of pieces, because whoever looks for addresses of people in the sources would take it for one. */
const withUser = (host: string) => ["tool me", `${host}:x`].join("@");

describe("commands", () => {
  it.each([
    ["git add one.txt", "git add two.txt"],
    ["touch one.txt", "touch 'the second.txt'"],
    ["curl -s https://a.example/1", "curl -s https://a.example/2"],
    ["python3 make.py --page=1", "python3 make.py --page=2"],
    ["./check.sh one.txt", "./check.sh two.txt"],
  ])("are alike: %s | %s", (one, other) => {
    expect(areAlike(command(one), command(other))).toBe(true);
  });

  it.each([
    ["another program", "touch one.txt", "rm one.txt"],
    ["another job of it", "git add one.txt", "git rm one.txt"],
    ["another job of the project", "make build", "make clean"],
    ["another script", "python3 one.py", "python3 two.py"],
    ["another host", "curl https://a.example/1", "curl https://b.example/1"],
    ["another port of it", "curl https://a.example/1", "curl https://a.example:81/1"],
    ["one more host", "curl https://a.example/1", "curl https://a.example/1 https://b.example/1"],
    ["a host in an option", "tool --to=https://a.example x.1", "tool --to=https://b.example x.1"],
    ["a host before a path", withUser("a.example"), withUser("b.example")],
    ["a host without a user", "tool a.example:x", "tool b.example:x"],
  ])("are not alike with %s: %s | %s", (_what, one, other) => {
    expect(areAlike(command(one), command(other))).toBe(false);
  });

  it.each([
    "touch one.txt; touch two.txt",
    "touch $(name)",
    "touch *.txt",
    "touch one.txt > log",
    "A=b touch one.txt",
    "touch ../one.txt",
    "touch /etc/one",
    "touch ~/one",
    "tool --out=/etc/one",
    "tool --out=../one",
    "sudo touch one.txt",
    "env touch one.txt",
    "xargs touch",
    "ssh a.example ls",
    "ping a.example",
    "curl a.example/1",
    "curl https://",
    "python3 -c 'print(1)'",
    "bash -c 'touch one.txt'",
    "sh",
    "git push origin one",
    "git -C sub add one.txt",
    "git remote add x y",
    "",
  ])("stand alone, even beside the same words: %s", (shell) => {
    expect(actKey(command(shell))).toBeNull();
  });

  it("are not alike in another folder, with another right or on another target", () => {
    const one = command("touch one.txt");
    expect(areAlike(one, command("touch two.txt", { folder: "sub" }))).toBe(false);
    expect(areAlike(one, command("touch two.txt", { permission: "container_run" }))).toBe(false);
    expect(areAlike(one, command("touch two.txt", { target: "a" }))).toBe(false);
    const inSub = command("touch one.txt", { folder: "sub" });
    expect(areAlike(inSub, command("touch two.txt", { folder: "sub" }))).toBe(true);
  });

  it("are the same with words of their own as with those of a shell", () => {
    const own = (...argv: string[]): ActionRequest => ({ ...command(""), command: { argv } });
    expect(areAlike(own("touch", "a; b"), own("touch", "c.txt"))).toBe(true);
    expect(areAlike(own("touch", "../a"), own("touch", "../a"))).toBe(false);
  });
});

describe("files", () => {
  it("are alike in one folder and with one right", () => {
    expect(areAlike(files("fs_write", "/p/a"), files("fs_write", "/p/b", "/p/c"))).toBe(true);
    expect(areAlike(files("fs_write", "/p/a"), files("fs_write", "/p/s/b"))).toBe(false);
    expect(areAlike(files("fs_write", "/p/a"), files("fs_read", "/p/b"))).toBe(false);
  });

  it("stand alone when one call has some in two folders, or none", () => {
    expect(actKey(files("fs_write", "/p/a", "/p/s/b"))).toBeNull();
    expect(actKey(files("fs_write"))).toBeNull();
  });
});
