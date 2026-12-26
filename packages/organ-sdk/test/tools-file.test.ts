/**
 * The tools of a tool pack (`tools.json`). The reader and the list of positive cases are the real ones, on real folders that the
 * test writes. Two runs of the kit go through a real kernel of their own, and one shows the check that refuses a pack.
 */
import { afterAll, describe, expect, it } from "vitest";
import { loadCases, loadSource, readTools, uncovered } from "../src/index.ts";
import { newFolder, removeFolders, writePlugin } from "./support/folder.ts";
import { check, failing, kit, KIT_WAIT as WAIT } from "./support/kit.ts";

afterAll(() => removeFolders());

const ENTRY = "export async function run(input) {\n  return input;\n}\n";
const PERMISSIONS = [{ permission: "process_exec", scopes: ["entry.mjs"] }];
const SUM = {
  name: "sum",
  description: "Adds numbers.",
  input_schema: {
    type: "object",
    properties: { numbers: { type: "array", items: { type: "number" } } },
    required: ["numbers"],
    additionalProperties: false,
  },
  reads_only: true,
};

/** A tool pack whose `tools.json` is the text given, or none at all for null. */
function packWith(tools: string | null, cases?: string): string {
  const files: Record<string, string> = { "entry.mjs": ENTRY };
  if (tools !== null) files["tools.json"] = tools;
  if (cases !== undefined) files["cases.json"] = cases;
  return writePlugin(newFolder(), files, {
    kind: "toolpack",
    ring: "ring_2b",
    permissions: PERMISSIONS,
  });
}

/** What the reader says of the folder: the names of its tools, or the code and the message of the refusal. */
function reading(folder: string): string {
  try {
    return readTools(loadSource(folder).files)
      .map(({ name }) => name)
      .join(",");
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    return `${code}: ${message}`;
  }
}

const wrong: [string, string | null, string][] = [
  ["no tools file at all", null, "ERR_TOOLS: a tool pack needs a tools.json"],
  ["a text that is no JSON", "[sum", "ERR_TOOLS: tools.json is not a strict JSON list"],
  ["an object instead of a list", '{"tools": []}', "ERR_TOOLS: tools.json must be a list"],
  ["an empty list", "[]", "ERR_TOOLS: a tool pack has at least one tool"],
  [
    "thirty-three tools",
    JSON.stringify(Array.from({ length: 33 }, (_, index) => ({ ...SUM, name: `t${index}` }))),
    "ERR_TOOLS: a tool pack has at most 32 tools",
  ],
  ["a tool that is no object", '["sum"]', "ERR_TOOLS: tool 1 of tools.json must be an object"],
  [
    "a member that the list does not know",
    JSON.stringify([{ ...SUM, timeout: 5 }]),
    "ERR_TOOLS: tool 1 of tools.json has a member that is unknown",
  ],
  [
    "a missing member",
    JSON.stringify([{ name: "sum", description: "x", input_schema: SUM.input_schema }]),
    "ERR_TOOLS: tool 1 of tools.json is missing reads_only",
  ],
  [
    "a name with a space",
    JSON.stringify([{ ...SUM, name: "adds numbers" }]),
    "ERR_TOOLS: tool 1 of tools.json has a name that no provider takes",
  ],
  [
    "a name in Greek",
    JSON.stringify([{ ...SUM, name: "άθροισμα" }]),
    "ERR_TOOLS: tool 1 of tools.json has a name that no provider takes",
  ],
  [
    "an empty description",
    JSON.stringify([{ ...SUM, description: "  " }]),
    "ERR_TOOLS: tool 1 of tools.json has no description",
  ],
  [
    "a description of 8001 signs",
    JSON.stringify([{ ...SUM, description: "x".repeat(8001) }]),
    "ERR_TOOLS: tool 1 of tools.json has a description that is too long",
  ],
  [
    "a schema that is no object",
    JSON.stringify([{ ...SUM, input_schema: { type: "string" } }]),
    "ERR_TOOLS: tool 1 of tools.json has a schema that is no object",
  ],
  [
    "a type that JSON does not have",
    JSON.stringify([
      { ...SUM, input_schema: { type: "object", properties: { a: { type: "file" } } } },
    ]),
    "ERR_TOOLS: tool 1 of tools.json has a type in its schema that JSON does not have",
  ],
  [
    "reads_only that is a text",
    JSON.stringify([{ ...SUM, reads_only: "yes" }]),
    "ERR_TOOLS: tool 1 of tools.json must say reads_only as true or false",
  ],
  [
    "the same name twice",
    JSON.stringify([SUM, { ...SUM, description: "Again." }]),
    "ERR_TOOLS: the tool sum is in the list twice",
  ],
];

describe("the list of tools in a tool pack", () => {
  it("reads two tools with their schemas, in the order of the file", () => {
    const two = JSON.stringify([SUM, { ...SUM, name: "count_words", reads_only: false }]);
    expect(reading(packWith(two))).toBe("sum,count_words");
  });

  it.each(wrong)("refuses %s", (_what, tools, refusal) => {
    expect(reading(packWith(tools))).toBe(refusal);
  });

  it("names every tool that no positive case calls", () => {
    const tools = readTools(
      loadSource(packWith(JSON.stringify([SUM, { ...SUM, name: "count" }]))).files,
    );
    const cases = {
      negative: [],
      positive: [{ case_id: "p-1", input: { tool: "sum", args: {} } }],
    };
    expect(uncovered(tools, cases)).toEqual(["count"]);
    expect(uncovered(tools, { negative: [], positive: [] })).toEqual(["sum", "count"]);
  });

  it("reads the cases of the folder beside the tools", () => {
    const cases = JSON.stringify({
      negative: [],
      positive: [{ case_id: "p-1", input: { tool: "sum", args: { numbers: [] } } }],
    });
    const folder = packWith(JSON.stringify([SUM]), cases);
    const tools = readTools(loadSource(folder).files);
    expect(uncovered(tools, loadCases(loadSource(folder)))).toEqual([]);
  });
});

describe("the kit on a tool pack", () => {
  it(
    "refuses a pack without its tools file, and says which check",
    async () => {
      const conformance = await kit(packWith(null));
      expect(check(conformance, "tools_file")).toMatchObject({
        ok: false,
        code: "ERR_TOOLS",
      });
      expect(failing(conformance)).toContain("tools_file|ERR_TOOLS");
    },
    WAIT,
  );

  it(
    "refuses a tool with no positive case, and names it",
    async () => {
      const cases = JSON.stringify({ negative: [], positive: [] });
      const conformance = await kit(packWith(JSON.stringify([SUM]), cases));
      expect(check(conformance, "tools_file")).toMatchObject({
        ok: false,
        code: "ERR_TOOLS",
        detail: "no positive case for sum",
      });
    },
    WAIT,
  );
});
