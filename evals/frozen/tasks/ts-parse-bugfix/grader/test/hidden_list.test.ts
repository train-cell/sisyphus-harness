import { test } from "node:test";
import assert from "node:assert/strict";
import { parseList } from "../src/list.ts";

test("spaces around items and a trailing comma", () => {
  assert.deepEqual(parseList("a, b,"), ["a", "b"]);
});

test("empty text gives no items", () => {
  assert.deepEqual(parseList(""), []);
});

test("items that are one letter are kept", () => {
  assert.deepEqual(parseList(" x ,  , y"), ["x", "y"]);
});

test("spaces inside an item are kept", () => {
  assert.deepEqual(parseList("hello big, world"), ["hello big", "world"]);
});

test("only empty items are dropped and duplicates stay", () => {
  assert.deepEqual(parseList("a, a,,b"), ["a", "a", "b"]);
});

test("a list of only commas and spaces is empty", () => {
  assert.deepEqual(parseList(" , ,, "), []);
  assert.deepEqual(parseList(","), []);
});

test("the order of the items is kept", () => {
  assert.deepEqual(parseList("b, c, a"), ["b", "c", "a"]);
});

test("Greek items are trimmed like any others", () => {
  assert.deepEqual(parseList("Ελλάδα,  Κύπρος ,"), ["Ελλάδα", "Κύπρος"]);
});

test("one item with spaces around it", () => {
  assert.deepEqual(parseList("  x  "), ["x"]);
});

test("a table of lists gives exact answers", () => {
  const cases = [
    ["1,2,3", ["1", "2", "3"]],
    ["a,,b", ["a", "b"]],
    [" , a , ", ["a"]],
    ["one two, three", ["one two", "three"]],
    ["z,y,x", ["z", "y", "x"]],
  ];
  for (const [text, want] of cases) {
    assert.deepEqual(parseList(text), want, `list ${JSON.stringify(text)}`);
  }
});

test("a semicolon does not split an item", () => {
  assert.deepEqual(parseList("a;b, c"), ["a;b", "c"]);
});
