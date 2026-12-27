/** Which files the program of an attempt has when it is an installed one: no git is there to name them (M8.1, plan §16.6). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filesOfProgram } from "../../../../evals/arena/program.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
});

function installed(...names: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "installed-"));
  folders.push(root);
  for (const name of names) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), name);
  }
  return root;
}

describe("the program of an attempt that was installed", () => {
  it("is every file of its places, and nothing that was written later or is only for people", async () => {
    const root = installed(
      ...["release.json", "brand.toml", "packages/cli/src/bin.ts", "python/harness_eval/a.py"],
      ...["defaults/skills/write/SKILL.md", "evals/arena/ours.ts"],
      ...["packages/cli/README.md", "python/harness_eval/__pycache__/a.cpython-312.pyc"],
      ...["templates/organs/x/test/x.test.ts", "node_modules/a/index.js"],
    );
    expect(await filesOfProgram(process.env, root)).toEqual([
      ...["brand.toml", "defaults/skills/write/SKILL.md", "evals/arena/ours.ts"],
      ...["packages/cli/src/bin.ts", "python/harness_eval/a.py", "release.json"],
    ]);
  });

  it("a folder that is no release and no checkout is an error, and not a program without files", async () => {
    await expect(filesOfProgram(process.env, installed("packages/a.ts"))).rejects.toThrow(
      "not a git repository",
    );
  });
});
