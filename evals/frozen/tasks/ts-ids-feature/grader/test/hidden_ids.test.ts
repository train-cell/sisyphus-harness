import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrefix, makeId } from "../src/ids.ts";

test("makeId joins the prefix and eight hex digits", () => {
  assert.match(makeId("inv"), /^inv-[0-9a-f]{8}$/);
});

test("two ids from the same prefix differ", () => {
  assert.notEqual(makeId("inv"), makeId("inv"));
});

test("a bad prefix is rejected", () => {
  assert.throws(() => makeId("BAD"));
  assert.throws(() => makeId(""));
  assert.equal(isPrefix("ab"), true);
});
