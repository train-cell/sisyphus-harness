/** What Tab offers after `@`: the names of the project, one folder at a time (extras §1). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { completionFor } from "../../src/tui/screen/completion.ts";
import { mentionsIn } from "../../src/work/attach.ts";

let root = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "at-"));
  for (const folder of [".git", "src/deep", "my docs"])
    mkdirSync(join(root, folder), { recursive: true });
  for (const name of [
    "README.md",
    "Δοκιμή.md",
    ".env",
    "src/a.ts",
    "src/b.ts",
    "my docs/one two.md",
    "bad\u001b[2J.txt",
  ])
    writeFileSync(join(root, name), "x\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const offered = async (typed: string) => {
  const found = await completionFor([], root, () => []).getSuggestions([typed], 0, typed.length, {
    signal: new AbortController().signal,
  });
  return found === null ? null : found.items.map(({ value }) => value);
};
const taken = async (typed: string, at = 0) => {
  const names = completionFor([], root, () => []);
  const found = await names.getSuggestions([typed], 0, typed.length, {
    signal: new AbortController().signal,
  });
  const item = found?.items[at];
  if (found == null || item === undefined) throw new Error("nothing is offered");
  return names.applyCompletion([typed], 0, typed.length, item, found.prefix).lines[0];
};

describe("the names after @", () => {
  it("are those of the project, with the two words for changes, and no hidden one and none that would act on the terminal", async () => {
    expect(await offered("Look at @")).toEqual([
      "@README.md",
      "@diff",
      '@"my docs/"',
      "@src/",
      "@staged",
      "@Δοκιμή.md",
    ]);
    expect(await offered("(@s")).toEqual(["@src/", "@staged"]);
    expect(await offered("@.")).toEqual(["@.env"]);
  });

  it("go on in a folder, whatever the size and the form of the letters", async () => {
    expect(await offered("See @src/")).toEqual(["@src/a.ts", "@src/b.ts", "@src/deep/"]);
    expect(await offered("@read")).toEqual(["@README.md"]);
    expect(await offered(`@${"Δοκιμή".normalize("NFD")}`)).toEqual(["@Δοκιμή.md"]);
    expect(await offered('@"my docs/one t')).toEqual(['@"my docs/one two.md"']);
  });

  it("stand in quotes when the words would end before the name does, and are left out when even these do not help", async () => {
    const odd = ["pages/[id].tsx", "pages/(group)/", "pages/a,b.ts", "pages/v1.", "pages/x:12"];
    mkdirSync(join(root, "pages/(group)"), { recursive: true });
    for (const name of [...odd.filter((one) => !one.endsWith("/")), 'pages/q"x.ts', "pages/a@.ts"])
      writeFileSync(join(root, name), "x\n");
    const names = (await offered("@pages/")) ?? [];
    expect(names).toEqual(
      ["(group)/", "[id].tsx", "a,b.ts", "a@.ts", "v1.", "x:12"].map((one) => `@"pages/${one}"`),
    );
    for (const name of names)
      expect(mentionsIn(`See ${name}`)).toEqual([{ name: name.slice(2, -1), lines: null }]);
    rmSync(join(root, "pages"), { recursive: true });
  });

  it("are none for a whole name, outside the project, and inside a word", async () => {
    for (const typed of [
      "@README.md",
      "@diff",
      "@../",
      "@src/../../",
      "@/etc/",
      "@~/",
      "someone@s",
      "@nothing",
    ])
      expect([typed, await offered(typed)]).toEqual([typed, null]);
  });

  it("stand in the line with their sign, and a folder can be gone on with", async () => {
    expect(await taken("Look at @READ")).toBe("Look at @README.md ");
    expect(await taken("Look at @sr")).toBe("Look at @src/");
    expect(await taken('Look at @"my docs/one')).toBe('Look at @"my docs/one two.md" ');
  });
});
