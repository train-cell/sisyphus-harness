import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrefix } from "../src/ids.ts";

test("short lower-case words are prefixes", () => {
  assert.equal(isPrefix("inv"), true);
});
