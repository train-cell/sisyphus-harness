import { describe, expect, it } from "vitest";
import { nearest } from "../src/names.ts";
import { search, type ToolChange, ToolRegistry, unknownTool } from "../src/registry.ts";
import { toolOf } from "./support/world.ts";

describe("the registry", () => {
  it("says what a source has added, taken away and changed", () => {
    const registry = new ToolRegistry([toolOf("one"), toolOf("two")]);
    const heard: ToolChange[] = [];
    const stop = registry.onChange((change) => heard.push(change));
    const same = toolOf("two");
    expect(registry.replace("mcp:test", [toolOf("one"), same])).toMatchObject({
      added: [],
      removed: [],
      changed: [],
    });
    expect(heard).toEqual([]);
    registry.replace("mcp:test", [toolOf("two", { description: "Another one." }), toolOf("three")]);
    expect(heard).toEqual([
      { source: "mcp:test", added: ["three"], removed: ["one"], changed: ["two"] },
    ]);
    stop();
    registry.remove("mcp:test");
    expect(heard).toHaveLength(1);
    expect(registry.all()).toEqual([]);
  });

  it("takes all tools of a source or none, and no name of another source", () => {
    const registry = new ToolRegistry([toolOf("mine", { source: "mcp:a" })]);
    const other = (name: string) => toolOf(name, { source: "mcp:b" });
    expect(() => registry.replace("mcp:b", [other("new"), other("mine")])).toThrow("another tool");
    expect(() => registry.replace("mcp:b", [other("new"), other("new")])).toThrow("another tool");
    expect(() => registry.replace("mcp:b", [other("new"), toolOf("x", { name: "a b" })])).toThrow();
    expect(registry.get("new")).toBeUndefined();
    expect(registry.get("mine")?.source).toBe("mcp:a");
  });
});

describe("finding a tool by words", () => {
  const tools = [
    toolOf("web_fetch", { description: "Reads a web page by its address." }),
    toolOf("notes_search", {
      description: "Ψάχνει στις σημειώσεις του χρήστη. Searches the notes.",
    }),
    toolOf("calendar_add", { description: "Βάζει ένα ραντεβού στο ημερολόγιο." }),
  ];
  const cases: [string, string][] = [
    ["web page", "web_fetch"],
    ["σημειώσεις", "notes_search"],
    ["ΣΗΜΕΙΩΣΕΙΣ", "notes_search"],
    ["σημειωσεισ", "notes_search"],
    ["ψάχνω search σημειώσεις", "notes_search"],
    ["ημερολογιο", "calendar_add"],
  ];
  it.each(cases)("%s", (words, name) => {
    expect(search(tools, words, 3)[0]?.name).toBe(name);
  });
  it("finds nothing for words that nobody has", () => {
    expect(search(tools, "zebra ζέβρα", 3)).toEqual([]);
  });
});

describe("a name that nobody has", () => {
  const known = ["web_fetch", "web_search", "notes_search", "read"];
  it.each([
    ["web_fetsh", ["web_fetch"]],
    ["WebFetch", ["web_fetch"]],
    ["fetch", ["web_fetch"]],
    ["reed", ["read"]],
    ["αναζήτηση", []],
    ["", []],
  ])("%s", (wrong, near) => {
    expect(nearest(wrong, known).slice(0, 1)).toEqual(near);
  });
  it("gives a typed error with the near names", () => {
    const error = unknownTool("web_fetsh", known);
    expect([error.code, error.message]).toEqual([
      "ERR_TOOL_UNKNOWN",
      'there is no tool "web_fetsh". Did you mean web_fetch, web_search?',
    ]);
  });
});
