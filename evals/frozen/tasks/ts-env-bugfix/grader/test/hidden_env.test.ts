import { test } from "node:test";
import assert from "node:assert/strict";
import { readFlag } from "../src/env.ts";

test("false-like values turn a flag off", () => {
  assert.equal(readFlag({ F: "false" }, "F"), false);
  assert.equal(readFlag({ F: "0" }, "F"), false);
  assert.equal(readFlag({ F: "No " }, "F"), false);
  assert.equal(readFlag({ F: "OFF" }, "F"), false);
});

test("an empty value is off and other text is on", () => {
  assert.equal(readFlag({ F: "" }, "F"), false);
  assert.equal(readFlag({ F: "yes" }, "F"), true);
});

test("spaces around the value do not matter", () => {
  assert.equal(readFlag({ F: "  OFF  " }, "F"), false);
  assert.equal(readFlag({ F: " 0 " }, "F"), false);
  assert.equal(readFlag({ F: " on " }, "F"), true);
});

test("a value of only spaces is empty and so off", () => {
  assert.equal(readFlag({ F: "   " }, "F"), false);
});

test("only the listed words turn a flag off", () => {
  assert.equal(readFlag({ F: "00" }, "F"), true);
  assert.equal(readFlag({ F: "0.0" }, "F"), true);
  assert.equal(readFlag({ F: "nope" }, "F"), true);
  assert.equal(readFlag({ F: "offline" }, "F"), true);
  assert.equal(readFlag({ F: "falsey" }, "F"), true);
  assert.equal(readFlag({ F: "o ff" }, "F"), true);
  assert.equal(readFlag({ F: "-" }, "F"), true);
});

test("the listed words are compared without case", () => {
  assert.equal(readFlag({ F: "FaLsE" }, "F"), false);
  assert.equal(readFlag({ F: "Off" }, "F"), false);
  assert.equal(readFlag({ F: "NO" }, "F"), false);
});

test("Greek words are not on the list, so they turn a flag on", () => {
  assert.equal(readFlag({ F: "όχι" }, "F"), true);
  assert.equal(readFlag({ F: "Όχι" }, "F"), true);
});

test("a missing name is off", () => {
  assert.equal(readFlag({}, "F"), false);
  assert.equal(readFlag({ F: undefined }, "F"), false);
});

test("the flag is read by its own name", () => {
  assert.equal(readFlag({ A: "0", B: "1" }, "B"), true);
  assert.equal(readFlag({ A: "0", B: "1" }, "A"), false);
});

test("a table of values gives exact answers", () => {
  const cases = [
    ["1", true],
    ["on", true],
    ["true", true],
    ["0", false],
    [" 0 ", false],
    ["NO", false],
    ["Off", false],
    ["", false],
    ["false", false],
    ["00", true],
  ];
  for (const [value, want] of cases) {
    assert.equal(readFlag({ F: value }, "F"), want, `value ${JSON.stringify(value)}`);
  }
});

test("one letter or a part of a listed word is on", () => {
  for (const value of ["n", "N", "f", "F", " f ", "o", "of", "fal", "y", "t"]) {
    assert.equal(readFlag({ F: value }, "F"), true, value);
  }
});

test("a sign or a suffix on a listed word is on", () => {
  assert.equal(readFlag({ F: "-0" }, "F"), true);
  assert.equal(readFlag({ F: "+0" }, "F"), true);
  assert.equal(readFlag({ F: "false0" }, "F"), true);
  assert.equal(readFlag({ F: "0 0" }, "F"), true);
});

test("a word the prompt does not list is on", () => {
  assert.equal(readFlag({ F: "disabled" }, "F"), true);
});

test("the name is read exactly as given", () => {
  assert.equal(readFlag({ f: "0", F: "1" }, "f"), false);
  assert.equal(readFlag({ f: "1", F: "0" }, "f"), true);
});
