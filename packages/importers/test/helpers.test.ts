/** Files of described helpers as they lie in a folder (plan §8.3). */
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { helperIn, helpersOf, Source } from "../src/index.ts";
import { folderWith, removeFolders } from "./support/folder.ts";

afterEach(removeFolders);

const REVIEWER = `---
name: επιθεωρητής
description: Looks at a change and says what is wrong with it.
tools: [Read, Grep, bash]
model: here/big
effort: high
---

Read the change first.

Then name file and line.
`;

it("reads each file of both folders with its head and its instructions, and no other file", async () => {
  const root = folderWith({
    ".agents/agents/b.md": REVIEWER,
    ".agents/agents/notes.txt": "no helper\n",
    ".agents/agents/deep/c.md": REVIEWER,
    ".claude/agents/a.md": "---\ndescription: Reads.\nmodel: inherit\n---\nRead.\n",
  });
  const found = await helpersOf(new Source(root));
  expect(found).toEqual([
    {
      ...{ name: "a", description: "Reads.", instructions: "Read.", path: ".claude/agents/a.md" },
      ...{ tools: null, model: null, effort: null, problem: null },
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    },
    {
      name: "επιθεωρητής",
      description: "Looks at a change and says what is wrong with it.",
      tools: ["Read", "Grep", "bash"],
      ...{ model: "here/big", effort: "high", problem: null },
      instructions: "Read the change first.\n\nThen name file and line.",
      path: ".agents/agents/b.md",
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    },
  ]);
});

it("follows no link out of the folder, and gives nothing without one", async () => {
  const root = folderWith({ ".agents/agents/a.txt": "x" });
  symlinkSync("/etc/hosts", join(root, ".agents/agents/out.md"));
  const source = new Source(root);
  expect(await helpersOf(source)).toEqual([]);
  expect(source.notes.map(({ path }) => path)).toEqual([".agents/agents/out.md"]);
  expect(await helpersOf(new Source(folderWith({ "a.txt": "x" })))).toEqual([]);
});

describe("a file that is no helper yet", () => {
  const problemOf = (text: string, file = "one.md") => helperIn(text, file).problem;
  const head = (lines: string, body = "Do it.") => `---\n${lines}\n---\n${body}\n`;

  it("says what is missing or too much", () => {
    expect(problemOf("Only words.\n")).toContain("no description");
    expect(problemOf(head("description: Reads.", ""))).toContain("no instructions");
    expect(problemOf(head("description: Reads.", "x".repeat(20_001)))).toContain("longer than");
    for (const name of ["a b", "../x", "a/b", "-x", "x".repeat(65)])
      expect(problemOf(head(`name: "${name}"\ndescription: Reads.`)), name).toContain(
        "usable name",
      );
    expect(helperIn(head('name: "a b"\ndescription: R.'), "kept.md").name).toBe("kept");
    expect(problemOf(head("description: Reads."), "two words.md")).toContain("usable name");
  });

  it("takes an empty list of tools as none, and a missing one as nothing said", () => {
    expect(helperIn(head("description: Reads.\ntools: []"), "a.md").tools).toEqual([]);
    expect(helperIn(head("description: Reads.\ntools:"), "a.md").tools).toEqual([]);
    expect(helperIn(head("description: Reads.\ntools: read, bash,"), "a.md").tools).toEqual([
      "read",
      "bash",
    ]);
    expect(helperIn(head("description: Reads."), "a.md").tools).toBeNull();
  });

  it("gives not every tool because a line that takes some away is written in another way", () => {
    for (const line of [
      "Tools: read",
      "tools : read",
      "tools:read",
      "  tools: read",
      "disallowedTools: Bash",
      "disallowed-tools: Bash",
      "allowed-tools: Read",
      '"tools": read',
      "tools: read\ntools: bash",
    ])
      expect(problemOf(head(`description: Reads.\n${line}`)) ?? "none", line).toContain(
        "does not count here",
      );
    // What stands in the instructions, or in the words of another line, is no line of the head.
    expect(problemOf(head("description: Reads.\ntools: read", "Tools: all"))).toBeNull();
    expect(problemOf(head("description: |\n  Reads.\n  Tools: none.\ntools: read"))).toBeNull();
    expect(problemOf(head("description: No tools: it only answers."))).toBeNull();
  });

  it("takes no name with a letter that nobody sees", () => {
    for (const sign of ["\u3164", "\u115f", "\uffa0"])
      expect(problemOf(head(`name: review${sign}\ndescription: Reads.`)) ?? "none").toContain(
        "usable name",
      );
  });
});
