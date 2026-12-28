import { describe, expect, it } from "vitest";
import type { JsonValue } from "../src/reader.ts";
import { schemaProblem } from "../src/schema/admit.ts";
import { type Measure, problems, type Schema } from "../src/schema/check.ts";

const object = (properties: object, extra: object = {}): Schema => ({
  type: "object",
  properties,
  ...extra,
});

describe("arguments against the schema of a tool", () => {
  const schema = object(
    {
      path: { type: "string", minLength: 1 },
      lines: { type: "integer", minimum: 1, maximum: 10 },
      kind: { enum: ["a", "b"] },
      list: { type: "array", items: { type: "string" }, maxItems: 2 },
      either: { anyOf: [{ type: "string" }, { type: "null" }] },
      όνομα: { type: "string" },
    },
    { required: ["path"], additionalProperties: false },
  );
  const cases: [string, JsonValue, string | null][] = [
    ["everything right", { path: "a", lines: 3, kind: "b", list: ["x"], either: null }, null],
    ["Greek names and values", { path: "σημείωση.md", όνομα: "Μαρία" }, null],
    ["a missing member", { lines: 1 }, "path: is missing"],
    ["a number written as text", { path: "a", lines: "3" }, "lines: must be integer"],
    ["a fraction for a whole number", { path: "a", lines: 1.5 }, "lines: must be integer"],
    ["a number that is too large", { path: "a", lines: 11 }, "lines: must be at most 10"],
    ["a value outside the list", { path: "a", kind: "c" }, 'kind: must be one of ["a","b"]'],
    ["an item of the wrong type", { path: "a", list: ["x", 1] }, "list[1]: must be string"],
    ["too many items", { path: "a", list: ["x", "y", "z"] }, "list: may have 2 items"],
    ["a name that nobody knows", { path: "a", paht: "b" }, "paht: is not a known argument"],
    ["none of the forms", { path: "a", either: 1 }, "either: fits none of the allowed forms"],
    ["an empty text", { path: "" }, "path: needs at least 1 characters"],
  ];
  it.each(cases)("%s", (_what, value, expected) => {
    expect(problems(schema, value)).toEqual(expected === null ? [] : [expected]);
  });

  it("does not repeat the value in its answer", () => {
    const secret = `sk-ant-${"x".repeat(30)}`;
    expect(problems(object({ n: { type: "number" } }), { n: secret }).join()).not.toContain(
      "sk-ant",
    );
  });

  it("follows references inside the schema and ends when they go round", () => {
    const tree = object(
      { child: { $ref: "#" }, name: { $ref: "#/$defs/name" } },
      { $defs: { name: { type: "string" } }, additionalProperties: false },
    );
    expect(problems(tree, { child: { child: { name: "x" } } })).toEqual([]);
    expect(problems(tree, { child: { child: { name: 1 } } })).toEqual([
      "child.child.name: must be string",
    ]);
    const round: Schema = {
      type: "object",
      $defs: { a: { $ref: "#/$defs/a" } },
      $ref: "#/$defs/a",
    };
    expect(problems(round, {})).toEqual(["the arguments: is nested too deeply"]);
  });

  it("gives up on a schema whose forms name each other, and does not hang", () => {
    const bomb: Schema = {
      type: "object",
      anyOf: [
        { $ref: "#", const: 1 },
        { $ref: "#", const: 2 },
      ],
    };
    const began = performance.now();
    expect(problems(bomb, {}).length).toBeGreaterThan(0);
    expect(performance.now() - began).toBeLessThan(5_000);
  });
});

describe("a word that whoever asks measures", () => {
  // stands in: the measure of whoever asks, such as the pattern of `run --schema` (`packages/cli/src/work/answer-schema.ts`).
  const even: Measure = ({ multipleOf }, value) =>
    multipleOf === 2 && typeof value === "number" && value % 2 !== 0 ? "is not even" : null;
  const two = { multipleOf: 2 };
  const schema = object({
    here: two,
    list: { type: "array", items: { $ref: "#/$defs/two" } },
    either: { anyOf: [two, { type: "null" }] },
    never: { not: two },
  });
  const whole = { ...(schema as object), $defs: { two } };

  it("counts at every place, also behind a reference and among several forms, and names the place", () => {
    const wrong = { here: 1, list: [2, 3], either: 5, never: 4 };
    expect(problems(whole, wrong, even)).toEqual([
      "here: is not even",
      "list[1]: is not even",
      "either: fits none of the allowed forms",
      "never: has a form that is not allowed",
    ]);
    expect(problems(whole, { here: 2, list: [], either: null, never: 3 }, even)).toEqual([]);
  });

  it("is left alone when nobody measures it", () => {
    expect(problems(whole, { here: 1, list: [3], either: 5 })).toEqual([]);
  });
});

describe("the definition of a tool before it is used", () => {
  it("takes an ordinary schema", () => {
    expect(schemaProblem(object({ a: { type: ["string", "null"] } }))).toBeNull();
  });
  const deep = (levels: number): object =>
    levels === 0 ? { type: "string" } : { type: "array", items: deep(levels - 1) };
  const wrong: [string, unknown, string][] = [
    ["no schema", null, "no schema"],
    ["a list", [], "no schema"],
    ["another type than an object", { type: "string" }, "is no object"],
    ["a type that JSON does not have", object({ a: { type: "file" } }), "does not have"],
    ["a reference to another place", object({ a: { $ref: "https://example.com/x" } }), "leads out"],
    ["a reference to nothing", object({ a: { $ref: "#/$defs/b" } }), "leads out"],
    ["properties that are a list", { type: "object", properties: [1] }, "no schema"],
    ["a property that is a text", object({ a: "string" }), "no schema"],
    ["names that are numbers", object({}, { required: [1] }), "without names"],
    ["a schema without end", object({ a: deep(40) }), "too deeply"],
    ["a schema of a megabyte", object({ a: { description: "x".repeat(1 << 20) } }), "too large"],
  ];
  it.each(wrong)("refuses %s", (_what, schema, why) => {
    expect(schemaProblem(schema)).toContain(why);
  });
});
