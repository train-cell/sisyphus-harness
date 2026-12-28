/** The hooks of a project are programs. Nobody has allowed them, so none starts when a copy of the project goes (plan §7.3). */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { dropCopy, dropFilled } from "../src/work/copy.ts";
import { dropTrial, trialName } from "../src/work/trial-copy.ts";

let home = "";
let root = "";
const git = (...words: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@localhost", ...words], {
    encoding: "utf8",
  });
const ran = () => join(home, "ran");

/** A copy as the harness makes one, and after it a hook for each thing that git tells of. */
function copied(name: string): { folder: string; branch: string } {
  const copy = { folder: `${root}-${BRAND.command}/${name}`, branch: `${BRAND.command}/${name}` };
  git("worktree", "add", "--quiet", "-b", copy.branch, "--", copy.folder);
  for (const hook of ["reference-transaction", "post-index-change", "post-checkout"])
    writeFileSync(join(root, ".git/hooks", hook), `#!/bin/sh\ntouch '${ran()}'\n`, { mode: 0o755 });
  return copy;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "copy-hooks-"));
  root = join(home, "project");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "first");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it.each<readonly [string, () => Promise<void>]>([
  ["a copy that no run has worked in", () => dropCopy(root, copied("one"))],
  ["a copy that got files", () => dropFilled(root, copied("two"))],
  [
    "the copy of a try",
    () => {
      const name = trialName();
      copied(name);
      return dropTrial(root, name);
    },
  ],
])("no hook of the project starts when %s goes", async (_, drop) => {
  await drop();
  expect(existsSync(`${root}-${BRAND.command}`)).toBe(false);
  expect(existsSync(ran())).toBe(false);
  expect(git("branch", "--format=%(refname:short)")).toBe("main\n");
});
