import { test } from "node:test";
import assert from "node:assert/strict";
import { parseList } from "../src/list.ts";

test("a plain pair", () => {
  assert.deepEqual(parseList("a,b"), ["a", "b"]);
});
