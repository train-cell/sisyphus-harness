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
