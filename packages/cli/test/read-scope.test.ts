/**
 * The read cache answers a read from memory only while what it reads is as it was. Git does not track a file that it ignores, so the
 * scope of a read of a file also says how that file is: its size and its times. The folders and the files are real.
 */
import { execFileSync } from "node:child_process";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitIn } from "@harness/context";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { readScopeOf, scopeOfRead } from "../src/work/read-scope.ts";

const HEAD = "b".repeat(40);
const EVIDENCE = `evidence://${"c".repeat(64)}`;

afterEach(removeFolders);

const readOf = (root: string, path: string) => readScopeOf(HEAD, "read", { path }, root);

describe("the scope of a read", () => {
  it("changes when a file that git ignores changes, even when it keeps its size", async () => {
    const root = folderWith({ ".gitignore": "cache.txt\n", "cache.txt": "aaaa" });
    const before = await readOf(root, "cache.txt");
    writeFileSync(join(root, "cache.txt"), "bbbb");
    utimesSync(join(root, "cache.txt"), new Date(), new Date(Date.now() + 5_000));
    expect(await readOf(root, "cache.txt")).not.toBe(before);
  });

  it("is the same while the file is the same", async () => {
    const root = folderWith({ ".gitignore": "cache.txt\n", "cache.txt": "aaaa" });
    expect(await readOf(root, "cache.txt")).toBe(await readOf(root, "cache.txt"));
  });

  it("is no answer from memory for a folder, for a file that is not there, or for one outside the project", async () => {
    const root = folderWith({ "src/x.txt": "x" });
    expect(await readOf(root, "src")).toBeNull();
    expect(await readOf(root, "missing.txt")).toBeNull();
    expect(await readOf(root, "../outside.txt")).toBeNull();
  });

  it("needs no look at a file for a stored output, which its digest names", async () => {
    const root = folderWith({});
    expect(await readOf(root, EVIDENCE)).toBe(HEAD);
  });

  it("is none for every other tool: what a job, a page or a person says next time is no matter of the files", async () => {
    const root = folderWith({ "cache.txt": "aaaa" });
    for (const [tool, values] of [
      ["job", { action: "list" }],
      ["web", { url: "https://example.com" }],
      ["ask", { question: "x" }],
      ["recall", { query: "x" }],
      ["code_search", { text: "x" }],
      ["mcp_demo_read", { path: "cache.txt" }],
    ] as const)
      expect(await readScopeOf(HEAD, tool, values, root), tool).toBeNull();
  });
});

describe("the scope of a read in a git project", () => {
  /** A real repository with one commit; the cache file is ignored, as a cache is. */
  function projectWith(files: Record<string, string>): string {
    const root = folderWith({ ".gitignore": "cache.txt\n", "tracked.txt": "t", ...files });
    const run = (args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "user.name=test",
          "-c",
          "user.email=test@example.invalid",
          ...args,
        ],
        { cwd: root },
      );
    run(["init", "-q"]);
    run(["add", "."]);
    run(["commit", "-q", "-m", "start"]);
    return root;
  }

  it("gives the file's own scope while the tree is clean, and none once a tracked file has changed", async () => {
    const root = projectWith({ "cache.txt": "aaaa" });
    const git = gitIn(root);
    const clean = await scopeOfRead(git, root, "read", { path: "cache.txt" });
    expect(clean).not.toBeNull();
    expect(clean).toContain(" ");
    writeFileSync(join(root, "tracked.txt"), "changed");
    expect(await scopeOfRead(git, root, "read", { path: "cache.txt" })).toBeNull();
  });

  it("changes when the ignored file changes, even when it keeps its size", async () => {
    const root = projectWith({ "cache.txt": "aaaa" });
    const git = gitIn(root);
    const before = await scopeOfRead(git, root, "read", { path: "cache.txt" });
    writeFileSync(join(root, "cache.txt"), "bbbb");
    utimesSync(join(root, "cache.txt"), new Date(), new Date(Date.now() + 5_000));
    expect(await scopeOfRead(git, root, "read", { path: "cache.txt" })).not.toBe(before);
  });
});
