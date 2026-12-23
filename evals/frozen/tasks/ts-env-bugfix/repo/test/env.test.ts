import { test } from "node:test";
import assert from "node:assert/strict";
import { readFlag } from "../src/env.ts";

test("a set value turns the flag on", () => {
  assert.equal(readFlag({ DEBUG: "1" }, "DEBUG"), true);
  assert.equal(readFlag({}, "DEBUG"), false);
});
