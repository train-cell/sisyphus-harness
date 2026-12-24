/** Files of triggered rules as they lie in a folder (plan §7.6). */
import { afterEach, expect, it } from "vitest";
import { PROJECT_RULES, rulesOf, Source } from "../src/index.ts";
import { folderWith, removeFolders } from "./support/folder.ts";

afterEach(removeFolders);

const RULE = `---
name: πρώτα-το-τεστ
where: text
triggers:
  - should work now
  - "#[ignore]"
  - λογικά δουλεύει
tools: [bash, edit]
quotes: yes
---

Τρέξε το τεστ.

Then say what came out.
`;

it("reads each file with its head and its text", async () => {
  const root = folderWith({
    ".agents/rules/b.md": RULE,
    ".agents/rules/a.md": "Only text.\n",
    ".agents/rules/README.md": "How to write rules.\n",
    ".agents/rules/notes.txt": "no rule\n",
    ".agents/rules/deep/c.md": RULE,
  });
  const source = new Source(root);
  expect(await rulesOf(source, PROJECT_RULES)).toEqual([
    {
      path: ".agents/rules/a.md",
      name: "",
      triggers: [],
      where: "",
      tools: [],
      quotes: "",
      text: "Only text.",
    },
    {
      path: ".agents/rules/b.md",
      name: "πρώτα-το-τεστ",
      triggers: ["should work now", "#[ignore]", "λογικά δουλεύει"],
      where: "text",
      tools: ["bash", "edit"],
      quotes: "yes",
      text: "Τρέξε το τεστ.\n\nThen say what came out.",
    },
  ]);
});

it("gives nothing without the folder", async () => {
  const source = new Source(folderWith({ "a.txt": "x" }));
  expect(await rulesOf(source, PROJECT_RULES)).toEqual([]);
  expect(source.notes).toEqual([]);
});
