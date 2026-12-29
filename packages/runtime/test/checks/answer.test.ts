/** The strict checks of an answer, each with the input that breaks it (plan 7.1 step 3, H4). */
import { describe, expect, it } from "vitest";
import { checkAnswer, correctionFor } from "../../src/checks/answer.ts";
import type { ToolShape } from "../../src/checks/arguments.ts";
import { REFUSALS } from "../../src/checks/codes.ts";
import { NOT_SIGNED } from "../../src/providers/habits.ts";
import type { WireCall, WireReport } from "../../src/providers/types.ts";

const edit: ToolShape = {
  name: "edit",
  description: "changes a file",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      line: { type: "integer" },
      note: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["path"],
    additionalProperties: false,
  },
};
const report: ToolShape = {
  name: "report",
  description: "takes an error",
  parameters: {
    type: "object",
    properties: { code: { type: "string" }, detail: { type: "string" } },
  },
};
const tools = new Map([edit, report].map((tool) => [tool.name, tool]));

const good = '{"path":"σημείωση.md"}';
const callOf = (extra: Partial<WireCall> = {}): WireCall => ({
  id: "c1",
  name: "edit",
  args: good,
  complete: true,
  mixed: false,
  ...extra,
});
const wireOf = (calls: WireCall[], extra: Partial<WireReport> = {}): WireReport => ({
  calls,
  ended: true,
  finish: calls.length > 0 ? "tool_calls" : "stop",
  cutByLength: false,
  tooLarge: false,
  usage: null,
  ...extra,
});
const codeOf = (calls: WireCall[], extra: Partial<WireReport> = {}) =>
  checkAnswer(wireOf(calls, extra), tools, true).defect?.code ?? null;

describe("an answer that may run", () => {
  it("has whole calls with strict arguments that fit", () => {
    const checked = checkAnswer(
      wireOf([
        callOf({ args: ' {"line": 3, "path":"δοκιμή/a b.md"} ' }),
        callOf({ id: "c2", args: '{"path":"x","tags":["α","b"]}' }),
      ]),
      tools,
      true,
    );
    expect(checked.defect).toBeNull();
    expect(checked.calls.map((call) => call.values)).toEqual([
      { line: 3, path: "δοκιμή/a b.md" },
      { path: "x", tags: ["α", "b"] },
    ]);
  });

  it("may have no call, or a call without any argument text", () => {
    expect(codeOf([])).toBeNull();
    expect(codeOf([callOf({ name: "report", args: "" })])).toBeNull();
    expect(codeOf([callOf({ name: "report", args: " \n" })])).toBeNull();
  });

  it("may have arguments that look like one of our own defects", () => {
    const args = '{"code":"ERR_JSON_SYNTAX","detail":"from a log"}';
    expect(codeOf([callOf({ name: "report", args })])).toBeNull();
  });
});

describe("a call under the name of a tool that another one calls", () => {
  // stands in: `tool_search` of packages/tools, because the runtime does not know the tools.
  const search: ToolShape = {
    name: "search",
    description: "finds and calls others",
    parameters: {
      type: "object",
      properties: { call: { type: "string" }, arguments: { type: "object" } },
      required: ["call"],
      additionalProperties: false,
    },
    takes: (name, values) => (name === "weather" ? { call: name, arguments: values } : null),
  };
  const both = new Map([edit, search].map((tool) => [tool.name, tool]));
  const callsOf = (...calls: WireCall[]) => checkAnswer(wireOf(calls), both, true).calls;
  const weather = callOf({ name: "weather", args: '{"place":"Αθήνα"}' });

  it("is a call of the tool that calls it, with the same arguments and the same ID", () => {
    expect(callsOf(weather)).toEqual([
      {
        id: "c1",
        name: "search",
        raw: weather.args,
        values: { call: "weather", arguments: { place: "Αθήνα" } },
        defect: null,
      },
    ]);
  });

  it("is refused for what the model has written, and not for the other form of it", () => {
    const [cut, unknown] = callsOf(
      { ...weather, args: '{"place":' },
      callOf({ id: "c2", name: "wether" }),
    );
    expect([cut?.name, cut?.defect?.code]).toEqual(["weather", "ERR_JSON_SYNTAX"]);
    expect([unknown?.name, unknown?.defect?.code]).toEqual(["wether", "ERR_TOOL_UNKNOWN"]);
  });

  it("leaves the call of a tool that the model has as it is, also when both have the name", () => {
    const own: ToolShape = { ...search, name: "weather", parameters: { type: "object" } };
    const all = new Map([search, own].map((tool) => [tool.name, tool]));
    const [mine] = checkAnswer(wireOf([weather]), all, true).calls;
    expect([mine?.name, mine?.values]).toEqual(["weather", { place: "Αθήνα" }]);
  });

  it("does not go back with a signature that was made for the other form", () => {
    const [signed, plain] = callsOf(
      { ...weather, signature: "made-for-weather" },
      callOf({ id: "c2", signature: "made-for-edit" }),
    );
    expect([signed?.signature, plain?.signature]).toEqual([NOT_SIGNED, "made-for-edit"]);
  });
});

describe("a call is refused", () => {
  it.each<[string, Partial<WireCall>]>([
    ["ERR_CALL_ID_MISSING", { id: "" }],
    ["ERR_CALL_ID_MISSING", { id: "c".repeat(257) }],
    ["ERR_CALL_MIXED", { mixed: true }],
    ["ERR_CALL_CUT", { complete: false }],
    ["ERR_TOOL_UNKNOWN", { name: "delete_everything" }],
    ["ERR_TOOL_UNKNOWN", { name: "Edit" }],
    ["ERR_JSON_DUPLICATE_KEY", { args: '{"path":"a","path":"b"}' }],
    ["ERR_JSON_DUPLICATE_KEY", { args: '{"path":"a","p\\u0061th":"b"}' }],
    ["ERR_JSON_DUPLICATE_KEY", { args: '{"path":"a","note":{"x":1,"x":1}}' }],
    ["ERR_JSON_NUMBER", { args: '{"path":"a","line":NaN}' }],
    ["ERR_JSON_NUMBER", { args: '{"path":"a","line":Infinity}' }],
    ["ERR_JSON_NUMBER", { args: '{"path":"a","line":-Infinity}' }],
    ["ERR_JSON_NUMBER", { args: '{"path":"a","line":1e999}' }],
    ["ERR_JSON_SYNTAX", { args: '{"path":"a"' }],
    ["ERR_JSON_SYNTAX", { args: '{"path":"a"} and more' }],
    ["ERR_JSON_SYNTAX", { args: "{'path':'a'}" }],
    ["ERR_JSON_UNICODE", { args: '{"path":"\\ud83d"}' }],
    ["ERR_JSON_DEPTH", { args: `${"[".repeat(80)}${"]".repeat(80)}` }],
    ["ERR_ARGUMENTS_NOT_OBJECT", { args: '["a"]' }],
    ["ERR_ARGUMENTS_NOT_OBJECT", { args: "null" }],
    ["ERR_TOOL_ARGUMENTS", { args: "{}" }],
    ["ERR_TOOL_ARGUMENTS", { args: '{"path":"a","unknown":1}' }],
    // The vendor's check bends each of these until it fits.
    ["ERR_TOOL_ARGUMENTS", { args: '{"path":"a","line":"42"}' }],
    ["ERR_TOOL_ARGUMENTS", { args: '{"path":"a","line":1.5}' }],
    ["ERR_TOOL_ARGUMENTS", { args: '{"path":7}' }],
    ["ERR_TOOL_ARGUMENTS", { args: '{"path":"a","tags":"one"}' }],
    ["ERR_TOOL_ARGUMENTS", { args: '{"path":"a","note":null}' }],
  ])("%s: %o", (code, extra) => {
    expect(codeOf([callOf(extra)])).toBe(code);
  });

  it("with what the tool adds for a model whose arguments do not fit, and only then", () => {
    const asked: unknown[] = [];
    // stands in: a tool of packages/tools that explains itself, because the runtime does not know the tools.
    const helpful: ToolShape = {
      ...(tools.get("edit") as ToolShape),
      explains: (values) => {
        asked.push(values);
        return "path is the name of a file";
      },
    };
    const saying = new Map([[helpful.name, helpful]]);
    const detailOf = (args: string) =>
      checkAnswer(wireOf([callOf({ args })]), saying, true).calls[0]?.defect?.detail ?? null;
    expect(detailOf("{}")).toMatch(/path.*: path is the name of a file$/);
    // Also when the vendor's check would have bent the value.
    expect(detailOf('{"path":7}')).toMatch(/^wrong type at path: path is the name of a file$/);
    expect(detailOf('{"path":"a"}')).toBeNull();
    expect(asked).toEqual([{}, { path: 7 }]);
  });

  it("when its ID is there twice, and both calls say so", () => {
    const checked = checkAnswer(
      wireOf([callOf(), callOf({ name: "report", args: "{}" })]),
      tools,
      true,
    );
    expect(checked.calls.map((call) => call.defect?.code)).toEqual([
      "ERR_CALL_ID_DUPLICATE",
      "ERR_CALL_ID_DUPLICATE",
    ]);
  });

  it("when its arguments are too large, counted in bytes and not in letters", () => {
    const limits = { maxCalls: 9, maxArgumentBytes: 40 };
    const greek = '{"path":"αααααααααααααααααααα"}';
    expect(greek.length).toBeLessThan(40);
    expect(checkAnswer(wireOf([callOf({ args: greek })]), tools, true, limits).defect?.code).toBe(
      "ERR_JSON_SIZE",
    );
    const latin = greek.replaceAll("α", "a");
    expect(checkAnswer(wireOf([callOf({ args: latin })]), tools, true, limits).defect).toBeNull();
  });
});

describe("a whole answer is refused", () => {
  it("when the output limit cut it, also without a tool call", () => {
    expect(codeOf([callOf()], { cutByLength: true })).toBe("ERR_ANSWER_LENGTH");
    expect(codeOf([], { cutByLength: true })).toBe("ERR_ANSWER_LENGTH");
  });

  it("when it says nothing and calls nothing", () => {
    expect(checkAnswer(wireOf([]), tools, false).defect?.code).toBe("ERR_ANSWER_EMPTY");
    expect(checkAnswer(wireOf([callOf()]), tools, false).defect).toBeNull();
  });

  it("when it is too large, or has too many calls", () => {
    expect(codeOf([], { tooLarge: true })).toBe("ERR_ANSWER_TOO_LARGE");
    const many = Array.from({ length: 65 }, (_, index) => callOf({ id: `c${index}` }));
    expect(codeOf(many)).toBe("ERR_CALLS_TOO_MANY");
    expect(codeOf(many.slice(1))).toBeNull();
  });

  it("when one of its calls has a defect, and every call gets a text that says so", () => {
    const calls = [callOf(), callOf({ id: "c2", args: '{"path":"μυστικό","path":"b"}' })];
    const checked = checkAnswer(wireOf(calls), tools, true);
    expect(checked.defect?.code).toBe("ERR_JSON_DUPLICATE_KEY");
    const defect = checked.defect;
    if (defect === null) throw new Error("no defect");
    const [first, second] = checked.calls.map((call) => correctionFor(call, defect));
    expect(first).toContain("nothing of this answer ran");
    expect(second).toMatch(/^Not run\. ERR_JSON_DUPLICATE_KEY: /);
    for (const line of [first, second]) {
      expect(line).toContain("ERR_JSON_DUPLICATE_KEY");
      expect(line?.length).toBeLessThan(400);
      expect(line).not.toContain("μυστικό");
    }
  });

  it("with a detail that names the place and is never long", () => {
    const bent = checkAnswer(wireOf([callOf({ args: '{"path":"a","tags":[1]}' })]), tools, true);
    expect(bent.defect?.detail).toBe("wrong type at tags.0");
    const unknown = `{"path":"a",${Array.from({ length: 200 }, (_, i) => `"χ${i}":1`).join(",")}}`;
    const long = checkAnswer(wireOf([callOf({ args: unknown })]), tools, true);
    expect([...(long.defect?.detail ?? "")].length).toBeLessThanOrEqual(300);
  });

  it("with a text for every code", () => {
    for (const [code, line] of Object.entries(REFUSALS)) {
      expect(code).toMatch(/^ERR_[A-Z_]+$/);
      expect(line.length).toBeGreaterThan(20);
    }
  });
});
